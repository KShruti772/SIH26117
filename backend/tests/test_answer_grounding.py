"""Deterministic source-level regressions; no application startup or persistent stores."""
import unittest
from types import SimpleNamespace
from unittest.mock import AsyncMock, MagicMock, patch

from backend.agents.controller.agent import AgentController, AgentPlan, AgentStep
from backend.app.verification.verifier import GroundingVerifier, make_grounding_verify_callback
from backend.rag.answer_grounding import (
    INSUFFICIENT_EVIDENCE, filter_relevant_chunks, is_general_question, check_answer_support,
)
from backend.rag.grounded_qa import GroundedQAService
from backend.rag.evidence_validator import AdaptiveRecoveryManager, ExtractionStrategy


def chunk(text, page=2, filename="inspection.pdf", similarity=0.8):
    return {"text": text, "similarity": similarity,
            "metadata": {"filename": filename, "page_number": page, "document_id": "fixture"}}


class AnswerGroundingTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        self.audit = patch("backend.security.audit.AuditLogger.log_event")
        self.audit.start()
        self.addCleanup(self.audit.stop)
        self.controller = AgentController.__new__(AgentController)
        self.controller.rag_service = MagicMock()
        self.controller.rag_service.list_documents.return_value = [{"id": "fixture", "filename": "inspection.pdf"}]
        self.context = MagicMock()
        self.context.resolved_target_doc = {"id": "fixture", "filename": "inspection.pdf"}
        self.context.format_for_prompt.return_value = "An image identifies cooling-water pump P-204A."
        self.context.resolved_execution_result = None
        self.context.resolved_model_info = None
        self.context.resolved_created_file = None
        self.context.resolved_target_artifact = None

    def test_general_question_ignores_previous_industrial_document(self):
        result = self.controller._classify_query("what is rag", context_package=self.context)
        self.assertEqual(result["category"], "CATEGORY_A")
        self.assertIsNone(result["target_doc"])
        self.controller.rag_service.list_documents.assert_not_called()

    def test_asset_question_requires_evidence(self):
        self.assertFalse(is_general_question("What is P-204A?"))
        self.assertEqual(self.controller._classify_query("What is P-204A?")["category"], "CATEGORY_B")
        self.assertEqual(self.controller._classify_query("What is a P-204A?")["category"], "CATEGORY_B")

    def test_irrelevant_and_low_similarity_chunks_excluded(self):
        unrelated = chunk("P-204A is an industrial cooling-water pump.")
        self.assertEqual(filter_relevant_chunks("what is rag", [unrelated]), [])
        self.assertEqual(filter_relevant_chunks("P-999 vibration", [unrelated]), [])
        self.assertEqual(filter_relevant_chunks("P-204A vibration", [unrelated]), [])
        self.assertEqual(filter_relevant_chunks("P-204A vibration", [chunk("P-204A vibration is 3.2 mm/s", similarity=0.1)]), [])

    def test_supported_claim_and_exact_citation(self):
        evidence = [chunk("P-204A vibration is 3.2 mm/s.")]
        self.assertEqual(check_answer_support("P-204A vibration is 3.2 mm/s. [Source: inspection.pdf | Page 2]", evidence), [])
        self.assertTrue(check_answer_support("P-204A vibration is 3.2 mm/s. [Source: inspection.pdf | Page 9]", evidence))
        self.assertTrue(check_answer_support("P-204A vibration is 8.5 mm/s. [Source: inspection.pdf | Page 2]", evidence))
        self.assertTrue(check_answer_support("P-999 vibration is 3.2 mm/s. [Source: inspection.pdf | Page 2]", evidence))
        self.assertTrue(check_answer_support("P-204A vibration is 3.2 mm/s; the pump is damaged. [Source: inspection.pdf | Page 2]", evidence))

    def test_uncited_claim_cannot_borrow_support_from_later_citation(self):
        evidence = [chunk("P-204A vibration is 3.2 mm/s.")]
        self.assertTrue(check_answer_support("The pump is safe to restart.\n\nP-204A vibration is 3.2 mm/s. [Source: inspection.pdf | Page 2]", evidence))
        self.assertTrue(check_answer_support("The pump is safe to restart. P-204A vibration is 3.2 mm/s. [Source: inspection.pdf | Page 2]", evidence))

    def test_verifier_invalid_coordinates_are_hard_failure(self):
        result = GroundingVerifier().verify("P-204A vibration is 3.2 mm/s. [Source: inspection.pdf | Page 9]", [chunk("P-204A vibration is 3.2 mm/s.")])
        self.assertFalse(result.passed)

    def test_no_evidence_does_not_verify_generated_domain_claim(self):
        step = AgentStep("answer", "answer", "text_generation", {"action": "generate_answer"})
        step.output = "P-204A is safe to restart."
        plan = AgentPlan("Inspect P-204A", category="CATEGORY_B")
        plan.steps = [step]
        callback = make_grounding_verify_callback(GroundingVerifier())
        self.assertFalse(callback(plan, step))
        step.output = INSUFFICIENT_EVIDENCE
        self.assertTrue(callback(plan, step))
        self.assertIn("abstention", step.verification_result.lower())

    async def execute_answer(self, question, evidence, generated, action="generate_answer"):
        controller = self.controller
        routing = MagicMock(selected_model="fixture", runtime_model_name="fixture")
        controller.model_router = SimpleNamespace(route=AsyncMock(return_value=routing))
        controller._call_llm = AsyncMock(return_value=generated)
        controller._emit_event = AsyncMock()
        plan = AgentPlan(question, category="CATEGORY_B")
        retrieval = AgentStep("retrieval", "retrieve", "text_generation", {"action": "document_wide_analysis" if action == "synthesize_document_summary" else "rag_search"})
        retrieval.output = evidence
        answer = AgentStep("answer", "answer", "text_generation", {"action": action, "user_query": question})
        plan.steps = [retrieval, answer]
        plan.current_step_index = 1
        self.assertTrue(await controller._execute_step(plan, answer))
        return answer

    async def test_irrelevant_evidence_abstains_before_model_call(self):
        answer = await self.execute_answer("P-999 vibration", [chunk("P-204A vibration is 3.2 mm/s.")], "invented")
        self.assertEqual(answer.output, INSUFFICIENT_EVIDENCE)
        self.controller._call_llm.assert_not_awaited()

    async def test_supported_industrial_answer_preserved(self):
        expected = "P-204A vibration is 3.2 mm/s. [Source: inspection.pdf | Page 2]"
        answer = await self.execute_answer("P-204A vibration", [chunk("P-204A vibration is 3.2 mm/s.")], expected)
        self.assertEqual(answer.output, expected)

    async def test_conflicting_measurements_surface_without_generation(self):
        answer = await self.execute_answer("P-204A vibration", [chunk("P-204A measured vibration is 3.2 mm/s."), chunk("P-204A measured vibration is 8.5 mm/s.", page=3)], "invented")
        self.assertIn("conflict", answer.output.lower())
        self.controller._call_llm.assert_not_awaited()

    async def test_unsupported_generation_replaced_with_abstention(self):
        answer = await self.execute_answer("P-204A vibration", [chunk("P-204A vibration is 3.2 mm/s.")], "P-999 vibration is 8.5 mm/s. [Source: inspection.pdf | Page 2]")
        self.assertEqual(answer.output, INSUFFICIENT_EVIDENCE)

    async def test_general_generation_does_not_receive_image_memory(self):
        controller = self.controller
        routing = MagicMock(selected_model="fixture", runtime_model_name="fixture")
        controller.model_router = SimpleNamespace(route=AsyncMock(return_value=routing))
        controller._call_llm = AsyncMock(return_value="RAG means retrieval-augmented generation.")
        controller._emit_event = AsyncMock()
        plan = AgentPlan("what is rag")
        step = AgentStep("answer", "answer", "text_generation", {"prompt": "what is rag"})
        self.assertTrue(await controller._execute_step(plan, step, context_package=self.context))
        self.assertEqual(controller._call_llm.await_args.args[1], "what is rag")
        self.assertIn("retrieval-augmented", step.output)
        controller._call_llm.return_value = "RAG refers to cooling-water pump P-204A in an image."
        self.assertTrue(await controller._execute_step(plan, step, context_package=self.context))
        self.assertNotIn("P-204A", step.output)

    async def test_general_knowledge_endpoint_does_not_search_index(self):
        service = GroundedQAService(self.controller.rag_service, MagicMock(), doc_generator=MagicMock())
        service._call_local_llm = AsyncMock(return_value={"text": "RAG means retrieval-augmented generation."})
        result = await service.generate_grounded_answer("what is rag", current_user={"id": 1, "role": "user"})
        service.rag_service.search.assert_not_called()
        self.assertIn("retrieval-augmented", result["answer"])
        self.assertEqual(result["knowledge_basis"], "general_knowledge")
        self.assertFalse(result["grounded"])

    async def test_document_qa_rejects_wrong_citation_and_irrelevant_sources(self):
        service = GroundedQAService(self.controller.rag_service, MagicMock(), doc_generator=MagicMock())
        service.rag_service.list_documents.return_value = []
        evidence = [chunk("P-204A measured vibration is 3.2 mm/s. Vibration limit is 7.0 mm/s.")]
        service.rag_service.search.return_value = evidence
        service._call_local_llm = AsyncMock(return_value={"text": "P-204A vibration is 3.2 mm/s. [Source: inspection.pdf | Page 9]"})
        with patch("backend.security.access_control.get_accessible_document_ids", return_value=["fixture"]):
            result = await service.generate_grounded_answer("P-204A vibration", current_user={"id": 1})
            self.assertEqual(result["answer"], INSUFFICIENT_EVIDENCE)
            self.assertFalse(result["grounded"])
            self.assertEqual(result["sources"], [])
            service._call_local_llm.reset_mock()
            result = await service.generate_grounded_answer("P-999 vibration", current_user={"id": 1})
            self.assertEqual(result["answer"], INSUFFICIENT_EVIDENCE)
            service._call_local_llm.assert_not_awaited()

    def test_visual_recovery_marker_is_not_evidence(self):
        with patch("backend.rag.evidence_validator.os.path.exists", return_value=True):
            result = AdaptiveRecoveryManager.execute_recovery(ExtractionStrategy.MULTIMODAL_VISION,
                     {"id": "fixture", "filename": "image.png", "source_path": "/synthetic/image.png"}, [1], "Describe this image")
        self.assertEqual(result, [])

    async def test_incorrect_compliance_conclusion_is_rejected(self):
        evidence = [chunk("P-204A measured vibration is 7.2 mm/s. Vibration limit is 6.0 mm/s.")]
        answer = await self.execute_answer("P-204A vibration", evidence,
                    "P-204A vibration is 7.2 mm/s, within the 6.0 mm/s limit. [Source: inspection.pdf | Page 2]")
        self.assertEqual(answer.output, INSUFFICIENT_EVIDENCE)

    async def test_document_summary_uses_same_answer_boundary(self):
        evidence = [chunk("P-204A vibration is 3.2 mm/s.")]
        supported = "P-204A vibration is 3.2 mm/s. [Source: inspection.pdf | Page 2]"
        answer = await self.execute_answer("Summarize the document", evidence, supported, "synthesize_document_summary")
        self.assertEqual(answer.output, supported)
        answer = await self.execute_answer("Summarize the document", evidence,
                    "P-999 vibration is 8.5 mm/s. [Source: inspection.pdf | Page 2]", "synthesize_document_summary")
        self.assertEqual(answer.output, INSUFFICIENT_EVIDENCE)

    async def test_vision_without_an_attached_image_abstains(self):
        controller = self.controller
        controller.ocr_service = None
        routing = MagicMock(selected_model="fixture", runtime_model_name="fixture")
        controller.model_router = SimpleNamespace(route=AsyncMock(return_value=routing))
        controller._call_llm = AsyncMock(return_value="P-204A is visible in the image.")
        controller._emit_event = AsyncMock()
        plan = AgentPlan("Analyze this image", category="CATEGORY_OCR")
        step = AgentStep("vision", "analyze", "vision", {"prompt": plan.request})
        self.assertTrue(await controller._execute_step(plan, step))
        self.assertEqual(step.output, INSUFFICIENT_EVIDENCE)
        controller._call_llm.assert_not_awaited()
