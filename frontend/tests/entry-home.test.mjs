import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const ts = require('typescript');
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const quietConsole = { log() {}, warn() {}, error() {} };
const tick = async () => { for (let i = 0; i < 12; i++) await Promise.resolve(); };
const deferred = () => {
  let resolve, reject;
  const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
};

// Execute the actual TypeScript modules; do not copy their business logic.
function loadSource(relative, dependencies = {}, globals = {}) {
  const filename = path.join(root, relative);
  const source = ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, target: ts.ScriptTarget.ES2020 }
  }).outputText;
  const compiledModule = { exports: {} };
  const context = vm.createContext({
    module: compiledModule, exports: compiledModule.exports,
    require: (id) => Object.hasOwn(dependencies, id) ? dependencies[id] : require(id),
    console: quietConsole, process: { env: { NODE_ENV: 'production' } },
    Headers, FormData, AbortController, URLSearchParams, URL, Error,
    setTimeout, clearTimeout, setInterval, clearInterval, queueMicrotask, ...globals
  });
  vm.runInContext(source, context, { filename });
  return compiledModule.exports;
}

// A deterministic hook host exercises mount, dependency changes and cleanup.
// JSX remains a React element tree; no browser layout is claimed by these tests.
function hookHost() {
  const hooks = [];
  let cursor = 0;
  let pending = [];
  const same = (a, b) => a && b && a.length === b.length && a.every((v, i) => Object.is(v, b[i]));
  const react = {
    useState(initial) {
      const i = cursor++;
      if (!hooks[i]) hooks[i] = { value: typeof initial === 'function' ? initial() : initial };
      return [hooks[i].value, (value) => { hooks[i].value = typeof value === 'function' ? value(hooks[i].value) : value; }];
    },
    useRef(initial) {
      const i = cursor++;
      if (!hooks[i]) hooks[i] = { current: initial };
      return hooks[i];
    },
    useEffect(effect, deps) {
      const i = cursor++;
      if (!same(hooks[i]?.deps, deps)) pending.push(() => {
        hooks[i]?.cleanup?.();
        hooks[i] = { deps, cleanup: effect() };
      });
    },
    useCallback(fn, deps) {
      const i = cursor++;
      if (!same(hooks[i]?.deps, deps)) hooks[i] = { deps, fn };
      return hooks[i].fn;
    },
    createContext() { return { Provider: function Provider() {} }; },
    useContext() { throw new Error('Unexpected context read'); }
  };
  return {
    react,
    render(component, props = {}) { cursor = 0; return component(props); },
    commit() { const effects = pending; pending = []; effects.forEach((effect) => effect()); },
    unmount() { hooks.forEach((hook) => hook.cleanup?.()); }
  };
}
function elements(tree, predicate) {
  const result = [];
  function visit(node) {
    if (Array.isArray(node)) return node.forEach(visit);
    if (!node || typeof node !== 'object' || !node.props) return;
    if (predicate(node)) result.push(node);
    visit(node.props.children);
  }
  visit(tree);
  return result;
}
const component = (name) => ({ __esModule: true, default: Object.assign(function View() {}, { displayName: name }) });

test('successful execution is labelled completed rather than factually verified', () => {
  const host = hookHost();
  const Panel = loadSource('components/views/LiveExecutionPanel.tsx', {
    react: host.react,
    'lucide-react': new Proxy({}, { get: (_, name) => name === '__esModule' ? true : function Icon() {} })
  }).default;
  const tree = host.render(Panel, { status: 'success', executionEvents: [], defaultExpanded: false });
  const labels = elements(tree, (node) => node.type === 'span').map((node) => node.props.children);
  assert.ok(labels.includes('Execution Completed'));
  assert.ok(!labels.includes('Execution Verified'));
});

test('knowledge answers preserve general explanations and conflict notices without claiming factual verification', () => {
  for (const [extra, label, answer] of [
    [{ knowledge_basis: 'general_knowledge' }, 'General knowledge', 'RAG means retrieval-augmented generation.'],
    [{ evidence_state: 'EVIDENCE_CONFLICTING' }, 'Conflicting evidence', 'Conflicting vibration measurements require review.'],
    [{ knowledge_basis: 'visual_inference' }, 'Visual inference (unverified)', 'The image may show a pump.'],
    [{ grounded: true }, 'Retrieved evidence', 'Vibration is 3.2 mm/s. [Source: inspection.pdf | Page 2]']
  ]) {
    const host = hookHost();
    const Widget = function Widget() {};
    const Markdown = function Markdown() {};
    const react = { ...host.react, useMemo: (compute) => compute() };
    const View = loadSource('components/views/KnowledgeBaseView.tsx', {
      react: { ...react, default: react },
      antd: { Alert: Widget, App: { useApp: () => ({ message: {} }) }, Button: Widget, Collapse: Widget,
        Empty: Object.assign(Widget, { PRESENTED_IMAGE_SIMPLE: 'empty' }), Input: Widget, InputNumber: Widget,
        Select: Widget, Tag: Widget, Typography: { Title: Widget, Paragraph: Widget } },
      '@ant-design/icons': new Proxy({}, { get: (_, name) => name === '__esModule' ? true : Widget }),
      '../../lib/api/rag': { ragApi: {} }, '../../lib/config/env': { env: {} },
      '../../lib/security/token': { getToken() {} }, '../ui/SafeMarkdown': { __esModule: true, default: Markdown }
    }).default;
    const tree = host.render(View, { documents: [], loading: false, query: 'question', topK: 5,
      result: { grounded: false, sources: [], query: 'question', answer, ...extra } });
    assert.ok(elements(tree, (node) => node.props.children === label).length > 0, label);
    assert.equal(elements(tree, (node) => node.type === Markdown)[0].props.content, answer);
  }
});

function homeFixture(auth = { user: null, loading: false }, globals = {}) {
  const host = hookHost();
  const calls = [];
  const failures = {};
  const responses = {};
  const health = { status: 'ok', services: { ai_runtime: 'healthy', audit_ledger: 'active' } };
  const apis = {};
  for (const name of ['rag', 'models', 'chat', 'audit', 'users', 'health']) {
    apis[name] = new Proxy({}, { get: (_, method) => async () => {
      const key = `${name}.${String(method)}`;
      calls.push(key);
      if (failures[key]) throw failures[key] instanceof Error ? failures[key] : new Error(failures[key]);
      if (Object.hasOwn(responses, key)) return responses[key];
      if (method === 'getHealth') return health;
      if (method === 'getCurrentModel') return null;
      return [];
    } });
  }
  const dependencies = {
    react: host.react,
    'next/navigation': { useRouter: () => ({ push() {}, replace() {} }) },
    antd: { Drawer: function Drawer() {}, Modal: antd.Modal },
    'lucide-react': new Proxy({}, { get: (_, name) => name === '__esModule' ? true : function Icon() {} }),
    '../components/providers/AuthProvider': { useAuth: () => auth },
    '../lib/config/env': { env: { apiUrl: 'http://test.local' } },
    '../lib/rag/intent': { parseGenerationIntent: () => ({ isGeneration: false }) },
    '../lib/api/client': { apiFetchBlob() {}, triggerBrowserBlobDownload() {} },
    '../lib/api/sandbox': { sandboxApi: {} },
    '../lib/api/approvals': { approvalsApi: {} }
  };
  for (const [name, api] of Object.entries(apis)) dependencies[`../lib/api/${name}`] = { [`${name}Api`]: api };
  const source = fs.readFileSync(path.join(root, 'app/page.tsx'), 'utf8');
  for (const match of source.matchAll(/from "(\.\.\/components\/[^"]+)"/g)) {
    if (!dependencies[match[1]]) dependencies[match[1]] = component(path.basename(match[1]));
  }
  const storage = { getItem: () => null, removeItem() {}, setItem() {} };
  const Home = loadSource('app/page.tsx', dependencies, { localStorage: storage, ...globals }).default;
  return { host, calls, auth, failures, responses, render: () => host.render(Home) };
}

test('signed-out Home renders its existing landing branch without protected requests', async () => {
  const f = homeFixture();
  const tree = f.render();
  assert.equal(tree.type.name, 'LandingPage');
  f.host.commit(); await tick();
  assert.deepEqual(f.calls, []);
});

test('Home waits for restoration, then loads dashboard data and admin activity', async () => {
  const f = homeFixture({ user: null, loading: true });
  f.render(); f.host.commit(); await tick();
  assert.deepEqual(f.calls, []);
  f.auth.user = { id: 1, username: 'admin', role: 'admin' };
  // Even an existing user must not trigger requests while restoration is loading.
  f.render(); f.host.commit(); await tick();
  assert.deepEqual(f.calls, []);
  f.auth.loading = false;
  f.render(); f.host.commit(); await tick();
  for (const name of ['rag.listDocuments', 'models.listRegistry', 'models.getCurrentModel', 'chat.listConversations', 'health.getHealth', 'audit.getLogs', 'audit.getSummary']) {
    assert.ok(f.calls.includes(name), name);
  }
  const shell = elements(f.render(), (e) => e.type.displayName === 'AppShell')[0];
  shell.props.setActiveTab('access');
  f.render(); f.host.commit(); await tick();
  assert.ok(f.calls.includes('users.listUsers'));
});

test('non-admin and mandatory-password users do not fetch restricted data', async () => {
  const f = homeFixture({ user: { id: 2, username: 'operator', role: 'user' }, loading: false });
  const tree = f.render(); f.host.commit(); await tick();
  assert.ok(f.calls.includes('rag.listDocuments'));
  assert.equal(f.calls.some((name) => name.startsWith('audit.')), false);
  elements(tree, (e) => e.type.displayName === 'AppShell')[0].props.setActiveTab('access');
  f.render(); f.host.commit(); await tick();
  assert.equal(f.calls.includes('users.listUsers'), false);
  const password = homeFixture({ user: { id: 3, role: 'admin', must_change_password: true }, loading: false });
  password.render(); password.host.commit(); await tick();
  assert.deepEqual(password.calls, []);
});

test('Home propagates API failures and keeps user-management failures out of empty metrics', async () => {
  const f = homeFixture({ user: { id: 1, role: 'admin' }, loading: false });
  Object.assign(f.failures, {
    'rag.listDocuments': 'Access denied', 'models.getCurrentModel': 'Runtime unavailable',
    'chat.listConversations': 'Network unavailable', 'health.getHealth': 'Health unavailable',
    'audit.getLogs': 'Audit access denied', 'users.listUsers': 'User registry access denied'
  });
  f.render(); f.host.commit(); await tick();
  const tree = f.render();
  const dashboard = elements(tree, (e) => e.type.displayName === 'DashboardView')[0].props;
  assert.equal(dashboard.documentsError, 'Access denied');
  assert.equal(dashboard.modelsError, 'Runtime unavailable');
  assert.equal(dashboard.conversationsError, 'Network unavailable');
  assert.equal(dashboard.healthError, 'Health unavailable');
  assert.equal(dashboard.activityError, 'Audit access denied');
  assert.equal(dashboard.health, null); assert.equal(dashboard.documentsLoading, false);
  assert.ok(f.calls.includes('audit.getSummary'), 'health failure must not suppress independent audit data');
  elements(tree, (e) => e.type.displayName === 'AppShell')[0].props.setActiveTab('access');
  f.render(); f.host.commit(); await tick();
  assert.equal(elements(f.render(), (e) => e.props.children === 'Unavailable').length, 4);
  assert.equal(elements(f.render(), (e) => e.props.children === 'No operator records found').length, 0);
});

function clientFixture(initialToken) {
  let token = initialToken;
  let events = 0;
  let redirects = 0;
  let href = '/';
  let response = new Response(JSON.stringify({ detail: 'Unauthorized' }), { status: 401 });
  const location = { pathname: '/', get href() { return href; }, set href(value) { redirects++; href = value; } };
  const client = loadSource('lib/api/client.ts', {
    '../config/env': { env: { apiUrl: 'http://test.local' } },
    '../security/token': { getToken: () => token, clearToken: () => { token = null; } }
  }, {
    window: { location, dispatchEvent() { events++; } },
    CustomEvent: class { constructor(type) { this.type = type; } },
    fetch: async () => response,
    setTimeout: () => 1, clearTimeout() {}
  });
  return { client, location, get token() { return token; }, set token(value) { token = value; },
    get events() { return events; }, get redirects() { return redirects; }, set response(value) { response = value; } };
}

test('public and failed-login 401s do not expire a session or redirect', async () => {
  const f = clientFixture(null);
  await assert.rejects(f.client.apiFetch('/documents'), { status: 401 });
  assert.equal(f.redirects, 0); assert.equal(f.events, 0);
  f.token = 'valid-session';
  await assert.rejects(f.client.apiFetch('/auth/login', { method: 'POST' }), { status: 401 });
  assert.equal(f.token, 'valid-session'); assert.equal(f.redirects, 0);
});

test('permission denial preserves authentication and exposes a distinct error', async () => {
  const f = clientFixture('valid-session');
  f.response = new Response('{}', { status: 403 });
  await assert.rejects(f.client.apiFetch('/audit'), (error) => error.status === 403 && error.message.includes('Access denied'));
  assert.equal(f.token, 'valid-session'); assert.equal(f.redirects, 0); assert.equal(f.events, 0);
});

test('late JSON and blob 401s cannot clear a newer token', async () => {
  for (const method of ['apiFetch', 'apiFetchBlob']) {
    const f = clientFixture('old-session');
    const reply = deferred(); f.response = reply.promise;
    const request = f.client[method]('/documents');
    f.token = 'new-session';
    reply.resolve(new Response('{}', { status: 401 }));
    await assert.rejects(request, { status: 401 });
    assert.equal(f.token, 'new-session'); assert.equal(f.events, 0); assert.equal(f.redirects, 0);
  }
});

test('current-session expiry clears once and avoids login redirect loops', async () => {
  const f = clientFixture('expired');
  await assert.rejects(f.client.apiFetch('/auth/me'), { status: 401 });
  assert.equal(f.token, null); assert.equal(f.events, 1); assert.equal(f.redirects, 1);
  assert.equal(f.location.href, '/login?expired=true');
  f.client.handleAuthExpiration('expired');
  assert.equal(f.redirects, 1); assert.equal(f.events, 1);
  const login = clientFixture('expired'); login.location.pathname = '/login';
  await assert.rejects(login.client.apiFetch('/auth/me'), { status: 401 });
  assert.equal(login.token, null); assert.equal(login.redirects, 0);
});

function providerFixture(logoutRequest = null) {
  const host = hookHost();
  const restore = deferred();
  let token = 'restoring-token';
  const listeners = {};
  let logoutCalls = 0;
  const timers = [];
  let profileCalls = 0;
  const Provider = loadSource('components/providers/AuthProvider.tsx', {
    react: host.react,
    '../../lib/api/auth': { authApi: { getProfile: () => ++profileCalls === 1 ? restore.promise : Promise.resolve({ id: 2, username: 'new-session' }), login: async () => { token = 'new-session-token'; }, logout: async () => { logoutCalls++; if (logoutRequest) await logoutRequest; token = null; } } },
    '../../lib/security/token': { getToken: () => token, clearToken: () => { token = null; } }
  }, { setTimeout: (fn) => { timers.push(fn); return timers.length; }, clearTimeout() {}, window: { location: { pathname: '/login' }, addEventListener: (name, fn) => { listeners[name] = fn; }, removeEventListener: (name) => { delete listeners[name]; } } }).AuthProvider;
  return { host, restore, listeners, get logoutCalls() { return logoutCalls; }, advanceTimers: () => timers.forEach((fn) => fn()), set token(value) { token = value; }, render: () => host.render(Provider).props.value };
}

test('restoration stays loading until profile settles and accepts a valid profile', async () => {
  const f = providerFixture();
  assert.equal(f.render().loading, true); f.host.commit(); await tick(); f.advanceTimers();
  assert.equal(f.render().loading, true);
  const profile = { id: 1, username: 'restored' };
  f.restore.resolve(profile); await tick();
  assert.equal(f.render().loading, false); assert.equal(f.render().user, profile);
});

test('expired, replaced and unmounted restorations cannot restore stale users', async () => {
  const expired = providerFixture(); expired.render(); expired.host.commit();
  expired.token = null; expired.listeners['aegis:auth_expired']();
  expired.restore.resolve({ id: 1 }); await tick();
  assert.equal(expired.render().user, null); assert.equal(expired.render().loading, false);
  const replaced = providerFixture(); replaced.render(); replaced.host.commit(); replaced.token = 'new-token';
  replaced.restore.resolve({ id: 1 }); await tick();
  assert.equal(replaced.render().user, null);
  const cancelled = providerFixture(); cancelled.render(); cancelled.host.commit(); cancelled.host.unmount();
  cancelled.restore.resolve({ id: 1 }); await tick();
  assert.equal(cancelled.render().user, null);
});

test('late restoration cannot overwrite a subsequent successful login', async () => {
  const f = providerFixture(); f.render(); f.host.commit();
  await f.render().login({ username: 'new-session', password: 'test-input' });
  assert.equal(f.render().user.id, 2);
  f.restore.resolve({ id: 1, username: 'old-session' }); await tick();
  assert.equal(f.render().user.id, 2); assert.equal(f.render().loading, false);
});

test('failed restoration settles loading without starting workspace requests', async () => {
  const f = providerFixture(); f.render(); f.host.commit();
  f.restore.reject(new Error('Backend unavailable')); await tick();
  assert.equal(f.render().loading, false); assert.equal(f.render().user, null);
  assert.equal(f.render().error, 'Backend unavailable');
});

const antd = require('antd');
const Dashboard = loadSource('components/views/DashboardView.tsx').default;
const dashboardProps = {
  role: 'admin', activeModelName: '', documentCount: 0, conversationCount: 0,
  documentsLoading: false, documentsError: null, conversationsLoading: false, conversationsError: null,
  modelsLoading: false, modelsError: null, health: null, healthLoading: false, healthError: null,
  recentLogs: [], activityLoading: false, activityError: null, onNavigate() {}, onNewConversation() {}
};

test('dashboard renders genuine zero results, but no numeric metrics for loading or errors', () => {
  const ready = Dashboard(dashboardProps);
  assert.deepEqual(elements(ready, (e) => e.type === antd.Statistic).map((e) => e.props.value), [0, 0]);
  const loading = Dashboard({ ...dashboardProps, documentsLoading: true, conversationsLoading: true, modelsLoading: true, healthLoading: true, activityLoading: true });
  assert.equal(elements(loading, (e) => e.type === antd.Statistic).length, 0);
  assert.ok(elements(loading, (e) => e.props.role === 'status').length >= 4);
  const denied = 'Access denied. You do not have the required permissions for this action.';
  const failed = Dashboard({ ...dashboardProps, documentsError: denied, conversationsError: 'Network unavailable', modelsError: denied, healthError: 'Health unavailable', activityError: denied });
  assert.equal(elements(failed, (e) => e.type === antd.Statistic).length, 0);
  assert.ok(elements(failed, (e) => e.type === antd.Alert && e.props.description === denied).length >= 3);
  assert.equal(elements(failed, (e) => e.type === antd.Table).length, 0);
});

test('dashboard audit status uses reported service state and limits activity to admins', () => {
  const unknown = Dashboard(dashboardProps);
  assert.ok(elements(unknown, (e) => e.type === antd.Tag && e.props.children === 'AUDIT STATUS UNKNOWN').length);
  const active = Dashboard({ ...dashboardProps, health: { services: { ai_runtime: 'healthy', audit_ledger: 'active' } } });
  assert.ok(elements(active, (e) => e.type === antd.Tag && e.props.children === 'AUDIT ACTIVE').length);
  const inactive = Dashboard({ ...dashboardProps, health: { services: { ai_runtime: 'degraded', audit_ledger: 'inactive' } } });
  assert.ok(elements(inactive, (e) => e.type === antd.Tag && e.props.children === 'AUDIT INACTIVE').length);
  const user = Dashboard({ ...dashboardProps, role: 'user' });
  assert.equal(elements(user, (e) => e.type === antd.Table).length, 0);
  assert.ok(elements(user, (e) => e.type === antd.Alert && e.props.title.includes('administrator access')).length);
});

// Phase 3: validate the real public landing tree without starting a live session.
test('landing navigation resolves to existing sections or the existing login route', () => {
  const home = homeFixture().render();
  const landing = home.type();
  const ids = new Set(elements(landing, (e) => e.props.id).map((e) => e.props.id));
  const links = elements(landing, (e) => e.type === 'a');
  assert.ok(links.filter((e) => e.props.href === '/login').length >= 2);
  for (const link of links) {
    const href = link.props.href;
    assert.ok(href === '/login' || (href.startsWith('#') && ids.has(href.slice(1))), href);
    assert.equal(link.props.onClick, undefined, 'navigation must work as a real link');
  }
  assert.equal(elements(landing, (e) => e.type === 'button').length, 0);
});

test('landing has semantic hierarchy, an honest preview and no simulated operational data', () => {
  const landing = homeFixture().render().type();
  const texts = [];
  function collect(node) {
    if (Array.isArray(node)) return node.forEach(collect);
    if (typeof node === 'string') texts.push(node);
    else if (node?.props) collect(node.props.children);
  }
  collect(landing);
  const content = texts.join(' ');
  assert.equal(elements(landing, (e) => e.type === 'h1').length, 1);
  assert.equal(elements(landing, (e) => e.type === 'h1')[0].props.children, 'Sovereign Evidence-to-Action Workbench');
  assert.equal(elements(landing, (e) => e.type === 'main' && e.props.id === 'landing-main')[0].props.tabIndex, -1);
  assert.ok(elements(landing, (e) => e.type === 'a' && e.props.href === '#landing-main').length);
  assert.match(content, /Illustrative layout.*No live session/);
  assert.match(content, /Network isolation and active controls depend on deployment configuration/);
  assert.match(content, /Contact your organisation/);
  assert.doesNotMatch(content, /NO DATA LEAVES|CLOUD DATA.*DISABLED|AUDIT.*ENABLED|request.*submitted/i);
  assert.equal(elements(landing, (e) => e.type === 'ol')[0].props.children.length, 5);
});

// Phase 4A: shared-shell behavior, with no fabricated production telemetry.
const healthModule = loadSource('lib/api/health.ts', { './client': { apiFetch: async () => ({ status: 'ok' }) } });
const reportedApi = healthModule.interpretApiReadiness({ status: 'ok' });
const authDependencies = (auth) => ({ '../providers/AuthProvider': { useAuth: () => auth } });
const headerModule = loadSource('components/layout/Header.tsx', authDependencies({ user: { username: 'reviewer', role: 'reviewer' }, signingOut: false, logout() {} }));

test('basic health verifies API responsiveness only; missing/unexpected status remains unknown', async () => {
  assert.equal(reportedApi.state, 'healthy');
  assert.match(reportedApi.detail, /does not verify subsystems, network isolation or security controls/);
  for (const value of [null, {}, { status: 'error' }, { services: { ai_runtime: 'healthy' } }]) {
    assert.equal(healthModule.interpretApiReadiness(value).state, 'unavailable');
  }
  let options;
  const api = loadSource('lib/api/health.ts', { './client': { apiFetch: async (url, config) => { assert.equal(url, '/health'); options = config; return { status: 'ok' }; } } }).healthApi;
  assert.equal((await api.getReadiness()).state, 'healthy');
  assert.equal(options.timeoutMs, 10000);
});

test('readiness propagates HTTP, network and bounded timeout failures through the real client', async () => {
  const http = clientFixture(null); http.response = new Response('{}', { status: 500 });
  const api = loadSource('lib/api/health.ts', { './client': http.client }).healthApi;
  await assert.rejects(api.getReadiness(), { status: 500 });
  for (const failure of ['network', 'timeout']) {
    let abort;
    const client = loadSource('lib/api/client.ts', {
      '../config/env': { env: { apiUrl: 'http://test.local' } },
      '../security/token': { getToken: () => null, clearToken() {} }
    }, {
      fetch: failure === 'network' ? async () => { throw new Error('offline'); } : (_, { signal }) => new Promise((_, reject) => signal.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' })))),
      setTimeout: (fn, delay) => { assert.equal(delay, 10000); abort = fn; return 1; }, clearTimeout() {}
    });
    const check = loadSource('lib/api/health.ts', { './client': client }).healthApi.getReadiness();
    if (failure === 'timeout') abort();
    await assert.rejects(check, { status: failure === 'timeout' ? 504 : 503 });
  }
});

test('sidebar shows actual roles, admin restrictions and consistent navigation categories', () => {
  for (const role of ['admin', 'reviewer', 'supervisor', 'lead', 'user']) {
    const Sidebar = loadSource('components/layout/Sidebar.tsx', authDependencies({ user: { username: 'test-user', role }, signingOut: false, logout() {} })).default;
    const tree = Sidebar({ activeTab: 'approvals', apiStatus: reportedApi, onNavigate() {} });
    assert.ok(elements(tree, (e) => e.type === antd.Tag && e.props.children === role).length);
    const menu = elements(tree, (e) => e.type === antd.Menu)[0].props;
    assert.equal(menu.items.some((g) => g.label === 'SECURITY'), role === 'admin');
    for (const group of menu.items) for (const item of group.children) {
      assert.equal(headerModule.TAB_LABELS[item.key][0].toUpperCase(), group.label);
    }
    assert.equal(menu.selectedKeys[0], 'approvals');
  }
});

test('header represents checking/error/reported API states and sign-out pending without isolation claims', () => {
  const Header = loadSource('components/layout/Header.tsx', authDependencies({ user: { username: 'long-user-name', role: 'lead' }, signingOut: true, logout() {} })).default;
  for (const status of [reportedApi, { state: 'checking', label: 'Checking API', detail: 'Waiting' }, { state: 'unavailable', label: 'API unavailable', detail: 'Timed out' }]) {
    const tree = Header({ activeTab: 'approvals', apiStatus: status, navigationId: 'aegis-mobile-navigation' });
    const tag = elements(tree, (e) => e.type === antd.Tag && e.props.role === 'status')[0];
    assert.equal(tag.props.title, status.detail);
    assert.ok(tag.props.children.includes(status.label));
    const signOut = elements(tree, (e) => e.type === antd.Button && e.props['aria-label'] === 'Signing out')[0];
    assert.equal(signOut.props.disabled, true); assert.equal(signOut.props.loading, true);
    assert.equal(signOut.props.children, 'Signing out…');
    assert.equal(elements(tree, (e) => e.type === antd.Tag && e.props.children === 'AIR-GAPPED').length, 0);
    const toggle = elements(tree, (e) => e.type === antd.Button && e.props['aria-label'] === 'Open navigation menu')[0];
    assert.equal(toggle.props['aria-controls'], undefined);
  }
  const openTree = Header({ activeTab: 'dashboard', apiStatus: reportedApi, navigationId: 'aegis-mobile-navigation', menuOpen: true });
  const openToggle = elements(openTree, (e) => e.type === antd.Button && e.props['aria-label'] === 'Close navigation menu')[0];
  assert.equal(openToggle.props['aria-controls'], 'aegis-mobile-navigation');
});

test('model switching is disabled and explained for non-admins while inference tests stay available', () => {
  for (const role of ['admin', 'reviewer', 'user']) {
    let switched = 0;
    const Models = loadSource('components/views/ModelsView.tsx', authDependencies({ user: { role } })).default;
    const tree = Models({ models: [{ model_id: 'local-model', is_active: false }], current: null, loading: false, error: null, runtimeState: "available", switching: null, testing: null, test: null, onSelect() { switched++; }, onTest() {} });
    const useModel = elements(tree, (e) => e.type === antd.Button && e.props.children === 'Use model')[0];
    assert.equal(useModel.props.disabled, role !== 'admin');
    useModel.props.onClick(); assert.equal(switched, role === 'admin' ? 1 : 0);
    assert.equal(elements(tree, (e) => e.type === antd.Button && e.props.children === 'Test')[0].props.disabled, false);
    assert.equal(elements(tree, (e) => typeof e.props.children === 'string' && e.props.children.startsWith('Only administrators')).length, role === 'admin' ? 0 : 1);
  }
});

function shellFixture() {
  const host = hookHost(); const readiness = deferred(); const listeners = {}; let focused = 0;
  const viewport = { innerWidth: 1200, addEventListener: (name, fn) => { listeners[name] = fn; }, removeEventListener: (name) => { delete listeners[name]; } };
  const props = { activeTab: 'dashboard', setActiveTab: (tab) => { props.activeTab = tab; } };
  const Shell = loadSource('components/layout/AppShell.tsx', {
    react: host.react,
    './Sidebar': component('Sidebar'),
    './Header': { ...component('Header'), TAB_LABELS: headerModule.TAB_LABELS },
    './PageContainer': { ...component('PageContainer'), focusWorkbenchHeading: () => { focused++; } },
    '../../lib/api/health': { healthApi: { getReadiness: () => readiness.promise } }
  }, { window: viewport }).default;
  return { host, readiness, props, get focused() { return focused; },
    render: () => host.render(Shell, props),
    resize: (width) => { viewport.innerWidth = width; listeners.resize(); } };
}

test('desktop navigation is discoverable and resizing closes mobile navigation without resetting desktop preference', async () => {
  const f = shellFixture(); f.render(); f.host.commit();
  assert.equal(elements(f.render(), (e) => e.type === antd.Layout.Sider)[0].props.collapsed, false);
  let header = elements(f.render(), (e) => e.type.displayName === 'Header')[0].props;
  assert.equal(header.apiStatus.state, 'checking'); header.onMenuToggle();
  f.resize(390); f.render(); f.host.commit();
  header = elements(f.render(), (e) => e.type.displayName === 'Header')[0].props;
  header.onMenuToggle();
  let drawer = elements(f.render(), (e) => e.type === antd.Drawer)[0].props;
  assert.equal(drawer.open, true); assert.equal(drawer.title, 'Workbench navigation');
  f.resize(420); assert.equal(elements(f.render(), (e) => e.type === antd.Drawer)[0].props.open, true);
  f.resize(1200); assert.equal(elements(f.render(), (e) => e.type === antd.Drawer)[0].props.open, false);
  assert.equal(elements(f.render(), (e) => e.type === antd.Layout.Sider)[0].props.collapsed, true);
  f.resize(390); assert.equal(elements(f.render(), (e) => e.type === antd.Drawer)[0].props.open, false);
  f.readiness.resolve(reportedApi); await tick();
  assert.equal(elements(f.render(), (e) => e.type.displayName === 'Header')[0].props.apiStatus.state, 'healthy');
});

test('shell navigation requests focus only for keyboard changes and waits for mobile drawer closure', async () => {
  const f = shellFixture(); f.render(); f.host.commit();
  let tree = f.render();
  elements(tree, (e) => e.type.displayName === 'Sidebar')[0].props.onNavigate('documents', false);
  assert.equal(elements(f.render(), (e) => e.type.displayName === 'PageContainer')[0].props.focusRequestRef.current, false);
  elements(f.render(), (e) => e.type.displayName === 'Sidebar')[0].props.onNavigate('models', true);
  assert.equal(elements(f.render(), (e) => e.type.displayName === 'PageContainer')[0].props.focusRequestRef.current, true);
  f.resize(390); tree = f.render();
  elements(tree, (e) => e.type.displayName === 'Header')[0].props.onMenuToggle();
  elements(f.render(), (e) => e.type.displayName === 'Sidebar')[0].props.onNavigate('settings', true);
  const drawer = elements(f.render(), (e) => e.type === antd.Drawer)[0].props;
  assert.equal(drawer.open, false); assert.equal(f.focused, 0);
  drawer.afterOpenChange(false); await tick(); assert.equal(f.focused, 1);
  assert.equal(elements(f.render(), (e) => e.type === 'a')[0].props.href, '#aegis-workbench-content');
});

test('shell health failures and unmounted checks cannot display reported success', async () => {
  const f = shellFixture(); f.render(); f.host.commit(); f.readiness.reject(new Error('Timed out')); await tick();
  const status = elements(f.render(), (e) => e.type.displayName === 'Header')[0].props.apiStatus;
  assert.equal(status.state, 'unavailable'); assert.equal(status.detail, 'Timed out');
  const stale = shellFixture(); stale.render(); stale.host.commit(); stale.host.unmount(); stale.readiness.resolve(reportedApi); await tick();
  assert.equal(elements(stale.render(), (e) => e.type.displayName === 'Header')[0].props.apiStatus.state, 'checking');
});

test('page container reuses its existing heading and focuses only when requested', () => {
  const host = hookHost(); const attributes = new Map(); let focused = 0;
  const heading = { getAttribute: (key) => attributes.get(key) ?? null, setAttribute: (key, value) => attributes.set(key, value), removeAttribute: (key) => attributes.delete(key), focus: () => { focused++; } };
  const react = { ...host.react, useRef: () => ({ current: { querySelector: () => heading } }) };
  const Page = loadSource('components/layout/PageContainer.tsx', { react }).default;
  const focusRequestRef = { current: false };
  const props = { activeTab: 'dashboard', pageTitle: 'Dashboard', focusRequestRef, deferFocus: false };
  const tree = host.render(Page, props); host.commit();
  assert.equal(tree.props.id, 'aegis-workbench-content'); assert.equal(tree.props.tabIndex, -1);
  assert.equal(attributes.get('aria-level'), '1'); assert.equal(focused, 0);
  focusRequestRef.current = true; props.activeTab = 'documents'; host.render(Page, props); host.commit();
  assert.equal(focused, 1); assert.equal(focusRequestRef.current, false);
  assert.equal(elements(tree, (e) => e.type === 'h1').length, 0, 'no duplicate visible heading');
  host.unmount(); assert.equal(attributes.has('aria-level'), false);
});

test('sign-out exposes pending state and deduplicates submissions across account controls', async () => {
  const request = deferred(); const f = providerFixture(request.promise);
  f.render(); f.host.commit(); f.restore.resolve({ id: 1 }); await tick();
  const logout = f.render().logout;
  const first = logout(); const second = logout();
  assert.equal(f.render().signingOut, true); assert.equal(f.logoutCalls, 1);
  request.resolve(); await Promise.all([first, second]);
  assert.equal(f.render().signingOut, false); assert.equal(f.render().user, null);
});

// Phase 4B.5: actual login source, with mocked authentication and navigation.
function loginFixture(initial = {}) {
  const host = hookHost(); const request = deferred(); const calls = []; const redirects = [];
  const auth = { user: null, loading: false, ...initial, login: (payload) => { calls.push(payload); return request.promise; } };
  const router = { replace: (url) => redirects.push(['replace', url]), push: (url) => redirects.push(['push', url]) };
  const Login = loadSource('app/login/page.tsx', {
    react: host.react, 'next/navigation': { useRouter: () => router },
    '../../components/providers/AuthProvider': { useAuth: () => auth }
  }, { window: { location: { search: '?expired=true' } } }).default;
  const render = () => host.render(Login);
  const form = (tree) => elements(tree, (e) => e.type === antd.Form)[0];
  const submit = (tree) => form(tree).props.onFinish({ username: ' account ', password: 'test-input' });
  return { host, auth, request, calls, redirects, render, form, submit };
}

test('login maps credential, inactive, network and timeout failures using response status and detail', async () => {
  for (const [error, expected] of [
    [{ status: 401, message: 'Token signature has expired or is invalid.' }, 'Invalid username or password.'],
    [{ status: 503, message: 'connection refused' }, 'The AEGIS backend is unavailable. Please try again.'],
    [{ status: 504 }, 'Sign-in timed out. Please try again.'],
    [{ status: 400, detail: 'User account is inactive' }, 'Your account is inactive. Please contact your administrator.'],
    [{ status: 400, detail: 'Unrelated validation failure' }, 'Something went wrong while signing you in. Please try again.'],
    [{ status: 500, message: 'internal sensitive details' }, 'Something went wrong while signing you in. Please try again.']
  ]) {
    const f = loginFixture(); const pending = f.submit(f.render()); f.request.reject(error); await pending;
    assert.equal(elements(f.render(), (e) => e.type === antd.Alert && e.props.type === 'error')[0].props.title, expected);
    assert.equal(elements(f.render(), (e) => e.type === antd.Button)[0].props.loading, false);
    assert.equal(f.form(f.render()).props.disabled, false);
    assert.equal(f.redirects.length, 0);
    await f.submit(f.render()); assert.equal(f.calls.length, 2);
  }
});

test('login guards duplicate submissions and exposes pending feedback until confirmed success', async () => {
  const f = loginFixture(); const tree = f.render(); const pending = f.submit(tree); const repeated = f.submit(tree);
  assert.equal(f.calls.length, 1); assert.equal(f.calls[0].username, 'account');
  f.auth.loading = true;
  const current = f.render(); const button = elements(current, (e) => e.type === antd.Button)[0];
  assert.equal(button.props.loading, true); assert.equal(button.props.disabled, true);
  assert.equal(f.form(current).props.disabled, true);
  assert.ok(elements(current, (e) => e.props.role === 'status' && e.props.children === 'Signing in…').length);
  assert.equal(f.redirects.length, 0);
  f.auth.user = { username: 'account' }; f.auth.loading = false; f.request.resolve(); await pending; await repeated;
  f.render(); f.host.commit(); assert.deepEqual(f.redirects, [['replace', '/']]);
});

test('login resets pending state after a confirmed request without inventing an authenticated user', async () => {
  const f = loginFixture(); const pending = f.submit(f.render()); f.request.resolve(); await pending;
  const tree = f.render(); f.host.commit();
  assert.equal(elements(tree, (e) => e.type === antd.Button)[0].props.loading, false);
  assert.equal(f.form(tree).props.disabled, false);
  assert.equal(f.redirects.length, 0);
});

test('login retains one h1 and expiry notice after restoration settles without a user', () => {
  const f = loginFixture({ loading: true }); let tree = f.render(); f.host.commit();
  assert.equal(elements(tree, (e) => e.type === antd.Form).length, 0);
  assert.ok(elements(tree, (e) => e.props.role === 'status' && e.props.children === 'Restoring your session…').length);
  f.auth.loading = false; tree = f.render(); f.host.commit();
  assert.equal(elements(tree, (e) => e.type === antd.Typography.Title && e.props.level === 1).length, 1);
  assert.equal(elements(tree, (e) => e.type === antd.Typography.Title).length, 1);
  assert.ok(f.form(tree)); assert.ok(elements(tree, (e) => e.type === antd.Alert && e.props.type === 'warning').length);
});

test('restored authenticated login redirects once without presenting a sign-in form', () => {
  const f = loginFixture({ loading: true }); f.render(); f.host.commit(); assert.equal(f.redirects.length, 0);
  f.auth.user = { username: 'restored' }; f.auth.loading = false;
  const tree = f.render(); f.host.commit(); f.render(); f.host.commit();
  assert.equal(elements(tree, (e) => e.type === antd.Form).length, 0);
  assert.deepEqual(f.redirects, [['replace', '/']]);
});


test('Home keeps discovered models when no runtime model is currently loaded', async () => {
  const f = homeFixture({ user: { id: 1, role: 'admin' }, loading: false });
  f.failures['models.getCurrentModel'] = Object.assign(new Error('No active model'), { status: 503, detail: 'No active local model is currently reported by the inference runtime.' });
  f.responses['models.listRegistry'] = [{ model_id: 'gemma3:4b', is_installed: true }];
  f.render(); f.host.commit(); await tick();
  const dashboard = elements(f.render(), (e) => e.type.displayName === 'DashboardView')[0].props;
  assert.equal(dashboard.modelsError, null);
  const shell = elements(f.render(), (e) => e.type.displayName === 'AppShell')[0].props;
  shell.setActiveTab('models'); f.render(); f.host.commit(); await tick();
  const models = elements(f.render(), (e) => e.type.displayName === 'ModelsView')[0].props;
  assert.equal(models.models.length, 1); assert.equal(models.current, null); assert.equal(models.error, null);
});

test('Home preserves discovery while exposing other active-model failures', async () => {
  for (const status of [403, 503]) {
    const f = homeFixture({ user: { id: 1, role: 'admin' }, loading: false });
    f.failures['models.getCurrentModel'] = Object.assign(new Error('Active model unavailable'), { status, detail: 'A different failure' });
    f.responses['models.listRegistry'] = [{ model_id: 'gemma3:4b', is_installed: true }];
    f.render(); f.host.commit(); await tick();
    const shell = elements(f.render(), (e) => e.type.displayName === 'AppShell')[0].props;
    shell.setActiveTab('models'); f.render(); f.host.commit(); await tick();
    const models = elements(f.render(), (e) => e.type.displayName === 'ModelsView')[0].props;
    assert.equal(models.models.length, 1); assert.equal(models.error, 'Active model unavailable');
  }
});


// Phase 4C.1: exercise source components with deterministic integrations.
function statusViewFixture(relative, overrides = {}, globals = {}) {
  const host = hookHost();
  const react = { ...host.react, useMemo: (compute) => compute() };
  const sourceModule = loadSource(relative, {
    react: { ...react, default: react },
    antd: { ...antd, App: { useApp: () => ({ message: { success() {}, error() {}, warning() {} } }) } },
    '../providers/AuthProvider': { useAuth: () => ({ user: { role: 'admin' } }) },
    '../../lib/api/approvals': { approvalsApi: {} },
    '../../lib/api/rag': { ragApi: {} },
    '../../lib/config/env': { env: { apiUrl: 'http://example.invalid' } },
    '../../lib/security/token': { getToken() {} },
    '../ui/SafeMarkdown': component('SafeMarkdown'),
    ...overrides
  }, globals);
  return { ...host, module: sourceModule };
}
const textContent = (tree) => {
  if (Array.isArray(tree)) return tree.map(textContent).join(' ');
  if (tree == null || typeof tree === 'boolean') return '';
  if (typeof tree !== 'object') return String(tree);
  return tree.props ? textContent(tree.props.children) : '';
};
const modelProps = { models: [], current: null, loading: false, error: null, runtimeState: 'unknown', switching: null, testing: null, test: null, onSelect() {}, onTest() {} };

test('models keep checking, unknown, unavailable and reported available distinct', () => {
  const f = statusViewFixture('components/views/ModelsView.tsx');
  for (const [runtimeState, label] of [['checking', 'CHECKING RUNTIME'], ['unknown', 'RUNTIME STATUS UNKNOWN'], ['unavailable', 'RUNTIME UNAVAILABLE'], ['available', 'RUNTIME REPORTED AVAILABLE']]) {
    const tree = f.render(f.module.default, { ...modelProps, runtimeState, models: [{ model_id: 'm' }] });
    assert.match(textContent(tree), new RegExp(label));
    const button = elements(tree, (e) => e.type === antd.Button && e.props.children === 'Use model')[0];
    assert.equal(button.props.disabled, runtimeState !== 'available');
  }
});

test('models do not fabricate zero counts, VRAM or a measured capacity percentage', () => {
  const f = statusViewFixture('components/views/ModelsView.tsx');
  for (const [extra, count] of [[{ loading: true }, 'Loading…'], [{ error: 'Discovery failed' }, 'Not determined'], [{}, 0]]) {
    const tree = f.render(f.module.default, { ...modelProps, ...extra });
    const stats = elements(tree, (e) => e.type === antd.Statistic);
    assert.equal(stats.find((e) => e.props.title === 'Local models').props.value, count);
    assert.equal(stats.find((e) => e.props.title === 'Estimated active VRAM').props.value, 'Not reported');
    assert.equal(elements(tree, (e) => e.type === antd.Progress).length, 0);
  }
  const tree = f.render(f.module.default, { ...modelProps, current: { model_id: 'm', estimated_vram_gb: 2.5 } });
  assert.equal(elements(tree, (e) => e.type === antd.Statistic && e.props.title === 'Estimated active VRAM')[0].props.value, 2.5);
});

test('approval outcomes do not turn decision recording into compilation or factual verification', () => {
  const { describeApprovalOutcome } = statusViewFixture('components/views/ApprovalsView.tsx').module;
  for (const execution of [undefined, { status: 'FAILED', success: false }, { status: 'WAITING_FOR_HUMAN' }, { status: 'COMPLETED', success: false }]) {
    const result = describeApprovalOutcome({ success: true, status: 'APPROVED', execution });
    assert.equal(result.type, 'warning');
    assert.doesNotMatch(result.message, /compiled|verified on disk|execution completed/i);
  }
  const completed = describeApprovalOutcome({ success: true, status: 'MODIFIED', execution: { status: 'COMPLETED', verification: 'PASS' } });
  assert.equal(completed.type, 'success');
  assert.match(completed.message, /does not establish factual verification/);
  assert.equal(describeApprovalOutcome({ success: false, status: 'APPROVED' }).type, 'error');
});

test('assistant workspace availability does not associate the first document with the answer', () => {
  const f = statusViewFixture('components/views/assistant/AssistantContextPanel.tsx', { '../../ui/Button': component('Button') });
  const tree = f.render(f.module.default, { documents: [{ id: 'unrelated', filename: 'P-204A.pdf', pages: 4 }], currentModel: null, isAdmin: false, onOpenDocuments() {}, onOpenModels() {} });
  assert.doesNotMatch(textContent(tree), /P-204A/);
  assert.match(textContent(tree), /1 authorized document available/);
  assert.match(textContent(tree), /Availability does not establish support/);
});

test('document versions preserve unknown status and distinguish viewed from latest', async () => {
  const versions = [{ id: 'old', version: 1 }, { id: 'new', version: 2, is_latest: true, status: 'indexed' }, { id: 'pending', version: 3, status: 'queued' }];
  const f = statusViewFixture('components/ui/DocumentVersionDrawer.tsx', { '../../lib/api/rag': { ragApi: { getDocumentVersions: async () => versions } } });
  const props = { open: true, document: versions[0], onClose() {} };
  f.render(f.module.default, props); f.commit(); await tick();
  const tree = f.render(f.module.default, props);
  const timeline = elements(tree, (e) => e.type === antd.Timeline)[0];
  const old = textContent(timeline.props.items[0].children);
  const latest = textContent(timeline.props.items[1].children);
  const queued = textContent(timeline.props.items[2].children);
  assert.match(old, /Viewed Version/); assert.doesNotMatch(old, /Latest Version|INDEXED/);
  assert.match(old, /STATUS NOT REPORTED/); assert.match(old, /Not reported/);
  assert.match(latest, /Latest Version/); assert.doesNotMatch(latest, /Viewed Version/);
  assert.match(latest, /INDEXED/); assert.doesNotMatch(queued, /INDEXED/);
  assert.match(textContent(tree), /Version 1 \(Viewed\)/);
  assert.match(textContent(tree), /Version 2 \(Latest\)/);
});

test('conflicting and unverified sources remain inspectable without implying support', () => {
  for (const extra of [{ evidence_state: 'EVIDENCE_CONFLICTING' }, { evidence_state: 'EVIDENCE_CONFLICTING', grounded: true }, { knowledge_basis: 'visual_inference' }]) {
    const f = statusViewFixture('components/views/KnowledgeBaseView.tsx');
    const tree = f.render(f.module.default, { documents: [], loading: false, query: 'question', topK: 5, result: { grounded: false, sources: [{ filename: 'inspection.pdf', pages: [2] }], answer: 'Review limitations.', query: 'question', ...extra } });
    assert.match(textContent(tree), /inspection.pdf/);
    assert.match(textContent(tree), /Returned sources \(support not established\)/);
    assert.equal(elements(tree, (e) => e.type === antd.Button && e.props.children === 'Generate report').length, 0);
  }
});

test('general knowledge does not present unrelated retrieved sources as supporting evidence', () => {
  const f = statusViewFixture('components/views/KnowledgeBaseView.tsx');
  const tree = f.render(f.module.default, { documents: [], loading: false, query: 'what is rag', topK: 5, result: { grounded: false, knowledge_basis: 'general_knowledge', sources: [{ filename: 'P-204A.pdf' }], answer: 'Retrieval-augmented generation.', query: 'what is rag' } });
  assert.doesNotMatch(textContent(tree), /P-204A/);
  assert.match(textContent(tree), /General knowledge/);
});


test('deployment overview and settings do not claim observed isolation or enforced policies', () => {
  for (const relative of ['components/views/SettingsView.tsx', 'components/views/AboutView.tsx']) {
    const f = statusViewFixture(relative, { '../../lib/api/auth': { authApi: {} } });
    const tree = f.render(f.module.default, { passwordForm: {}, setPasswordForm() {}, onSubmit() {}, loading: false });
    assert.doesNotMatch(textContent(tree), /POLICIES ENFORCED|Sovereign Mode|No cloud routing|processed entirely on-premise/);
    assert.match(textContent(tree), /configuration|Configuration/);
    if (relative.includes('Settings')) {
      const descriptions = elements(tree, (e) => e.type === antd.Descriptions);
      assert.equal(descriptions.flatMap((e) => e.props.items || []).find((e) => e.key === 'api').children, 'http://example.invalid');
      assert.equal(elements(tree, (e) => e.type === antd.Switch && e.props.checked === true && e.props.disabled === true).length, 0);
    }
  }
});

test('sandbox labels do not claim measured runtime details or network containment', () => {
  const f = statusViewFixture('components/views/SandboxView.tsx', { '../../lib/api/sandbox': { sandboxApi: {} } });
  const tree = f.render(f.module.default, { code: '', setCode() {}, executing: false, response: null, error: null, onExecute() {} });
  assert.doesNotMatch(textContent(tree), /ZERO CLOUD CALLS|SUBPROCESS ISOLATION|LOCAL CPU ONLY|Python 3.12/);
  assert.match(textContent(tree), /ISOLATION NOT VERIFIED HERE/);
});

test('approval handler and banner report execution failure even when decision recording succeeds', async () => {
  const calls = [];
  const result = { success: true, status: 'APPROVED', execution: { status: 'FAILED', success: false } };
  const f = statusViewFixture('components/views/ApprovalsView.tsx', {
    antd: { ...antd, App: { useApp: () => ({ message: { warning: (text) => calls.push(['warning', text]), success: (text) => calls.push(['success', text]), error() {} } }) } },
    '../../lib/api/approvals': { approvalsApi: { approve: async () => result, getById: async () => ({ approval: { id: 'a', status: 'APPROVED' } }), listAll: async () => ({ approvals: [] }) } }
  });
  const tree = f.render(f.module.default, { initialApprovalId: 'a' });
  const approve = elements(tree, (e) => e.type === antd.Modal && e.props.okText === 'Confirm & Resume Execution')[0];
  assert.ok(approve, 'approval action exists');
  await approve.props.onOk();
  assert.equal(calls[0][0], 'warning');
  assert.match(calls[0][1], /Execution did not complete successfully/);
  await tick();
  const updated = f.render(f.module.default, { initialApprovalId: 'a' });
  const banner = elements(updated, (e) => e.type === antd.Alert && e.props.title === 'Decision Recorded: APPROVED')[0];
  assert.equal(banner.props.type, 'warning');
  assert.match(textContent(banner.props.description), /FAILED/);
});


test('Home passes health checking, failure and missing subsystem signals to models without boolean coercion', async () => {
  for (const [response, failure, expected] of [[{ status: 'ok', services: {} }, null, 'unknown'], [null, 'Health request failed', 'unavailable'], [{ status: 'ok', services: { ai_runtime: 'healthy' } }, null, 'available'], [{ status: 'ok', services: { ai_runtime: 'degraded' } }, null, 'unavailable']]) {
    const f = homeFixture({ user: { id: 1, role: 'admin' }, loading: false });
    f.responses['health.getHealth'] = response;
    if (failure) f.failures['health.getHealth'] = failure;
    const shell = elements(f.render(), (e) => e.type.displayName === 'AppShell')[0];
    shell.props.setActiveTab('models');
    assert.equal(elements(f.render(), (e) => e.type.displayName === 'ModelsView')[0].props.runtimeState, 'checking');
    f.host.commit(); await tick();
    assert.equal(elements(f.render(), (e) => e.type.displayName === 'ModelsView')[0].props.runtimeState, expected);
  }
});


// Phase 4C.2: shared contracts and real server-rendered Markdown, without browser claims.
test('shared buttons preserve variants, form behavior and names while exposing pending state', () => {
  const Button = loadSource('components/ui/Button.tsx').default;
  let clicked = 0;
  for (const [variant, color, antVariant] of [['primary', 'primary', 'solid'], ['secondary', undefined, 'outlined'], ['destructive', 'danger', 'solid'], ['ghost', undefined, 'text'], ['icon', undefined, 'text']]) {
    const tree = Button({ variant, type: 'submit', size: 'small', disabled: true, loading: true, title: 'Refresh data', onClick: () => clicked++, children: variant === 'icon' ? undefined : 'Save' });
    assert.equal(tree.type, antd.Button);
    assert.equal(tree.props.color, color); assert.equal(tree.props.variant, antVariant);
    assert.equal(tree.props.htmlType, 'submit'); assert.equal(tree.props.size, 'small');
    assert.equal(tree.props.disabled, true); assert.equal(tree.props['aria-busy'], true);
    assert.equal(tree.props['aria-label'], variant === 'icon' ? 'Refresh data' : undefined);
    tree.props.onClick();
  }
  assert.equal(clicked, 5);
  assert.equal(Button({ variant: 'icon', title: 'Fallback', 'aria-label': 'Explicit name' }).props['aria-label'], 'Explicit name');
});

test('shared cards retain loading, error and empty precedence with a section heading', () => {
  const Card = loadSource('components/ui/Card.tsx').default;
  const pending = Card({ title: 'Documents', description: 'Account-visible records', loading: true, error: 'Failed', empty: true, children: 'Records', status: 'Checking', footer: 'Footer' });
  assert.equal(elements(pending.props.title, (e) => e.type === 'h2').length, 1);
  assert.equal(elements(pending.props.title, (e) => e.type === 'h1').length, 0);
  assert.equal(pending.props.extra, 'Checking'); assert.deepEqual(Array.from(pending.props.actions), ['Footer']);
  assert.equal(pending.props['aria-busy'], true);
  assert.match(textContent(pending), /Loading data/);
  assert.equal(elements(pending, (e) => e.props.role === 'status').length, 1);
  assert.equal(elements(pending, (e) => e.type === antd.Alert).length, 0);
  const failed = Card({ error: 'Failed', empty: true });
  assert.equal(elements(failed, (e) => e.type === antd.Alert)[0].props.description, 'Failed');
  assert.equal(elements(failed, (e) => e.type === antd.Empty).length, 0);
  const empty = Card({ empty: true, emptyMessage: 'No documents' });
  assert.equal(elements(empty, (e) => e.type === antd.Empty)[0].props.description, 'No documents');
  assert.equal(Card({ children: 'Real records' }).props.children, 'Real records');
});

test('shared badges preserve semantic colors and expose a neutral unknown label', () => {
  const Badge = loadSource('components/ui/StatusBadge.tsx').default;
  for (const [status, color] of [['healthy', 'success'], ['error', 'error'], ['warning', 'warning'], ['loading', 'processing'], ['not reported', 'default'], ['', 'default']]) {
    const tree = Badge({ status });
    assert.equal(tree.props.color, color);
    assert.equal(textContent(tree).trim(), status || 'Unknown');
    assert.equal(String(elements(tree, (e) => e.type === antd.Badge)[0].props['aria-hidden']), 'true');
  }
  assert.equal(textContent(Badge({ status: 'warning', label: 'Evidence incomplete' })).trim(), 'Evidence incomplete');
});

test('real Markdown rendering stays below page heading level and retains safe links and readable tables/code', async () => {
  const markdown = await import('react-markdown');
  const gfm = await import('remark-gfm');
  const { renderToStaticMarkup } = require('react-dom/server');
  const Markdown = loadSource('components/ui/SafeMarkdown.tsx', { 'react-markdown': markdown, 'remark-gfm': gfm }).default;
  const content = '# Answer\n\n## Evidence\n\n### Details\n\n| Source | Page |\n| --- | --- |\n| inspection.pdf | 2 |\n\n```python\nprint(1)\n```\n\n[Safe](https://example.invalid) [Unsafe](javascript:alert(1))\n\n<script>alert(1)</script>';
  const html = renderToStaticMarkup(require('react').createElement(Markdown, { content }));
  assert.doesNotMatch(html, /<h1(?:>|\s)|<script|href="javascript:/);
  assert.match(html, /<h2[^>]*>Answer<\/h2>/); assert.match(html, /<h3[^>]*>Evidence<\/h3>/);
  assert.match(html, /<h4[^>]*>Details<\/h4>/);
  assert.match(html, /aegis-markdown-table-wrap/); assert.match(html, /scope="col"/);
  assert.match(html, /rel="noreferrer noopener"/);
  assert.equal((html.match(/<pre(?:>|\s)/g) || []).length, 1);
  assert.match(html, /tabindex="0"[^>]*aria-label="python code"/);
  assert.match(html, /role="region"[^>]*aria-label="Response table"/);
  assert.doesNotMatch(html, /<pre>\s*<div/);
});

const foundationCss = require('postcss').parse(fs.readFileSync(path.join(root, 'app/globals.css'), 'utf8'));
const cssDeclarations = (selector) => {
  const declarations = {};
  foundationCss.walkRules(selector, (rule) => rule.walkDecls((decl) => { declarations[decl.prop] = decl.value; }));
  return declarations;
};
const foundationTokens = cssDeclarations(':root');
const resolveToken = (name) => {
  const value = foundationTokens[name];
  return value?.startsWith('var(') ? resolveToken(value.slice(4, -1)) : value;
};
function contrastRatio(first, second) {
  const luminance = (hex) => {
    const channels = hex.slice(1).match(/../g).map((channel) => parseInt(channel, 16) / 255).map((channel) => channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4);
    return channels[0] * 0.2126 + channels[1] * 0.7152 + channels[2] * 0.0722;
  };
  const a = luminance(first), b = luminance(second);
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
}

test('existing CSS colors and Ant Design seed tokens remain aligned with readable shared text and focus colors', () => {
  const Provider = loadSource('components/providers/AntdProvider.tsx').AntdProvider;
  const theme = Provider({ children: null }).props.theme;
  assert.equal(theme.algorithm, antd.theme.darkAlgorithm);
  for (const [token, css] of [['colorPrimary', '--accent-primary'], ['colorBgBase', '--background'], ['colorBgContainer', '--panel-bg'], ['colorBgElevated', '--surface-raised'], ['colorText', '--foreground'], ['colorTextSecondary', '--text-secondary'], ['colorBorder', '--card-border']]) assert.equal(theme.token[token], resolveToken(css));
  for (const [token, css] of [['fontSize', '--font-size-body'], ['fontSizeSM', '--font-size-metadata'], ['controlHeight', '--control-height'], ['controlHeightSM', '--control-height-sm'], ['controlHeightLG', '--control-height-lg'], ['borderRadius', '--radius-md'], ['borderRadiusLG', '--radius-lg']]) assert.equal(theme.token[token], parseFloat(resolveToken(css)));
  for (const surface of ['--background', '--panel-bg', '--surface-raised']) {
    assert.ok(contrastRatio(resolveToken('--foreground'), resolveToken(surface)) >= 4.5);
    assert.ok(contrastRatio(resolveToken('--text-secondary'), resolveToken(surface)) >= 4.5);
    assert.ok(contrastRatio(resolveToken('--focus-ring'), resolveToken(surface)) >= 3);
  }
});

test('shared CSS retains shrink/wrap/scroll guards and reduced motion without fragile new selectors', () => {
  assert.equal(cssDeclarations('.aegis-page-container')['min-width'], '0');
  assert.equal(cssDeclarations('.aegis-page-content')['min-width'], '0');
  assert.equal(cssDeclarations('.aegis-card-component')['min-width'], '0');
  assert.equal(cssDeclarations('.aegis-status-badge')['white-space'], 'normal');
  assert.equal(cssDeclarations('.aegis-button.ant-btn')['white-space'], 'normal');
  assert.equal(cssDeclarations('.aegis-markdown-table-wrap')['overflow-x'], 'auto');
  const motionSelectors = new Set();
  foundationCss.walkAtRules('media', (rule) => {
    if (rule.params === '(prefers-reduced-motion: reduce)') rule.walkRules((child) => {
      const declarations = Object.fromEntries(child.nodes.filter((node) => node.type === 'decl').map((node) => [node.prop, node.value]));
      if (declarations.animation === 'none' && declarations.transition === 'none') child.selectors.forEach((selector) => motionSelectors.add(selector));
    });
  });
  for (const selector of ['.aegis-button', '.aegis-card-component', '.aegis-status-badge', '.aegis-markdown']) assert.ok(motionSelectors.has(selector), selector);
  let focusForLinks = false, focusForSummary = false;
  foundationCss.walkRules((rule) => { if (rule.selectors.includes('a:focus-visible')) focusForLinks = true; if (rule.selectors.includes('summary:focus-visible')) focusForSummary = true; });
  assert.ok(focusForLinks); assert.ok(focusForSummary);
});

test('shell keeps its established navigation behavior at narrow, breakpoint and wide viewport inputs', () => {
  const f = shellFixture(); f.render(); f.host.commit();
  for (const width of [320, 767, 768, 1440]) {
    f.resize(width); f.render(); f.host.commit();
    const tree = f.render();
    const header = elements(tree, (e) => e.type.displayName === 'Header')[0];
    const sider = elements(tree, (e) => e.type === antd.Layout.Sider)[0];
    const drawer = elements(tree, (e) => e.type === antd.Drawer)[0];
    if (width < 768) assert.equal(sider, undefined);
    else assert.equal(sider.props.collapsed, false);
    header.props.onMenuToggle();
    const changed = f.render();
    if (width < 768) {
      assert.equal(elements(changed, (e) => e.type === antd.Drawer)[0].props.open, true);
      elements(changed, (e) => e.type.displayName === 'Header')[0].props.onMenuToggle();
    } else {
      assert.equal(drawer.props.open, false);
      assert.equal(elements(changed, (e) => e.type === antd.Layout.Sider)[0].props.collapsed, true);
      elements(changed, (e) => e.type.displayName === 'Header')[0].props.onMenuToggle();
    }
  }
  f.host.unmount();
});


// Phase 4C.3: observable source interactions with mocked services.
test('history entries support Enter and Space without changing selection/navigation', () => {
  const f = statusViewFixture('components/views/HistoryView.tsx');
  const selected = [], navigated = [];
  const timestamp = new Date().toISOString();
  const props = { conversations: [{ id: 'c', title: 'Conversation', updated_at: timestamp }], conversationsLoading: false, conversationsError: null,
    sandboxHistory: [{ id: 's', code: 'print(1)', timestamp }], knowledgeHistory: [{ id: 'k', query: 'Evidence question', timestamp }],
    onSelectConversation: (id) => selected.push(id), onSelectSandbox: (item) => selected.push(item.id), onSelectKnowledge: (item) => selected.push(item.id), onNavigateTab: (tab) => navigated.push(tab) };
  const entries = elements(f.render(f.module.default, props), (e) => e.props.role === 'button');
  assert.equal(entries.length, 3);
  for (const entry of entries) {
    assert.equal(entry.props.tabIndex, 0); assert.match(entry.props['aria-label'], /^Open /);
    let prevented = 0;
    entry.props.onKeyDown({ key: 'Escape', preventDefault() { prevented++; } });
    for (const key of ['Enter', ' ']) entry.props.onKeyDown({ key, preventDefault() { prevented++; } });
    assert.equal(prevented, 2);
  }
  assert.equal(selected.length, 6); assert.deepEqual(new Set(navigated), new Set(['chat', 'rag', 'sandbox']));
});

test('conversation selection and confirmed deletion are separate native controls', () => {
  const f = statusViewFixture('components/views/ChatSidebar.tsx');
  let selected = 0, deleted = 0;
  const tree = f.render(f.module.default, { conversations: [{ id: 'c', title: 'Example', created_at: new Date().toISOString() }], activeSessionId: 'c', loading: false, error: null, searchQuery: '', onSelectConversation() { selected++; }, onDeleteConversation() { deleted++; } });
  const select = elements(tree, (e) => e.type === 'button' && e.props['aria-label'] === 'Open conversation: Example')[0];
  const remove = elements(tree, (e) => e.type === 'button' && e.props['aria-label'] === 'Delete Example')[0];
  assert.equal(select.props.type, 'button'); assert.equal(select.props['aria-current'], 'true');
  assert.equal(elements(select, (e) => e.type === 'button').length, 1);
  assert.equal(elements(tree, (e) => e.props.role === 'button').length, 0);
  assert.ok(remove); assert.equal(remove.props.onClick, undefined);
  select.props.onClick(); assert.equal(selected, 1); assert.equal(deleted, 0);
  const confirmation = elements(tree, (e) => e.type === antd.Popconfirm)[0];
  assert.equal(confirmation.props.title, 'Delete this conversation?');
  confirmation.props.onConfirm(); assert.equal(deleted, 1); assert.equal(selected, 1);
});

async function resetFixture() {
  const f = homeFixture({ user: { id: 1, role: 'admin' }, loading: false });
  f.responses['users.listUsers'] = [{ id: 2, username: 'operator', role: 'user', is_active: true }];
  const shell = elements(f.render(), (e) => e.type.displayName === 'AppShell')[0];
  shell.props.setActiveTab('access'); f.render(); f.host.commit(); await tick();
  const open = elements(f.render(), (e) => typeof e.props.onClick === 'function' && textContent(e).includes('Reset Password')).find((e) => e.type.displayName === 'Button');
  assert.ok(open); open.props.onClick();
  return { ...f, modal: () => elements(f.render(), (e) => e.type === antd.Modal)[0], input: () => elements(f.render(), (e) => e.type === 'input' && e.props.id === 'admin-reset-password')[0], form: () => elements(f.render(), (e) => e.type === 'form' && e.props.onSubmit)[1] };
}

test('admin reset guards duplicate submissions and dismissal, then reports failures accurately', async () => {
  const f = await resetFixture();
  assert.equal(f.modal().props.open, true); assert.equal(f.modal().props.title, 'Reset Operator Password');
  const form = () => elements(f.modal(), (e) => e.type === 'form')[0];
  await form().props.onSubmit({ preventDefault() {} });
  assert.ok(elements(f.modal(), (e) => e.props.role === 'alert').length);
  assert.equal(f.input().props['aria-invalid'], true);
  f.input().props.onChange({ target: { value: 'evaluation-password' } });
  const request = deferred(); f.responses['users.resetPassword'] = request.promise;
  const handler = form().props.onSubmit;
  const pending = handler({ preventDefault() {} }); const duplicate = handler({ preventDefault() {} });
  assert.equal(f.calls.filter((name) => name === 'users.resetPassword').length, 1);
  assert.equal(f.modal().props.keyboard, false); assert.equal(f.modal().props.mask.closable, false);
  f.modal().props.onCancel(); assert.equal(f.modal().props.open, true);
  assert.equal(f.input().props.disabled, true);
  assert.ok(elements(f.modal(), (e) => e.props.role === 'status' && e.props.children === 'Resetting password…').length);
  request.reject(new Error('Request unavailable')); await pending; await duplicate;
  assert.equal(f.input().props.disabled, false); assert.equal(f.input().props['aria-invalid'], false); assert.equal(f.modal().props.keyboard, true);
  assert.match(textContent(elements(f.modal(), (e) => e.props.role === 'alert')[0]), /Request unavailable/);
  f.modal().props.onCancel(); assert.equal(f.modal().props.open, false); f.host.unmount();
});

test('admin reset announces success only after the request completes', async () => {
  const f = await resetFixture(); f.input().props.onChange({ target: { value: 'evaluation-password' } });
  const request = deferred(); f.responses['users.resetPassword'] = request.promise;
  const pending = elements(f.modal(), (e) => e.type === 'form')[0].props.onSubmit({ preventDefault() {} });
  assert.doesNotMatch(textContent(f.modal()), /Successfully reset/);
  request.resolve({}); await pending;
  assert.match(textContent(f.modal()), /Successfully reset password/);
  assert.equal(f.input().props.disabled, true);
  f.modal().props.onCancel(); f.host.unmount();
});

function accessFixture(validation = async () => ({ permission: 'READ', reason: 'Evaluation review' })) {
  const request = deferred(); const calls = []; let closed = 0;
  const form = { validateFields: validation, resetFields() {} };
  const Form = Object.assign(function Form() {}, { useForm: () => [form], Item: antd.Form.Item });
  const f = statusViewFixture('components/ui/AccessRequestModal.tsx', {
    antd: { ...antd, Form, App: { useApp: () => ({ message: { success() {}, error() {} } }) } },
    '../../lib/api/rag': { ragApi: { requestDocumentAccess: (...args) => { calls.push(args); return request.promise; } } }
  });
  const props = { open: true, resourceId: 'doc', onClose() { closed++; } };
  return { ...f, request, calls, get closed() { return closed; }, render: () => f.render(f.module.default, props), submit: (tree) => elements(tree.props.footer, (e) => e.type === antd.Button && e.props.loading !== undefined)[0].props.onClick() };
}

test('access requests guard validation and pending submission, expose errors and restore safe dismissal', async () => {
  const f = accessFixture(); const tree = f.render(); const pending = f.submit(tree); const repeated = f.submit(tree); await tick();
  assert.equal(f.calls.length, 1); assert.equal(f.render().props.keyboard, false);
  f.render().props.onCancel(); assert.equal(f.closed, 0);
  assert.ok(elements(f.render(), (e) => e.props.role === 'status').length);
  f.request.reject(new Error('Access request unavailable')); await pending; await repeated;
  assert.equal(f.render().props.keyboard, true);
  assert.match(elements(f.render(), (e) => e.type === antd.Alert)[0].props.description, /Access request unavailable/);
  f.render().props.onCancel(); assert.equal(f.closed, 1);
});

test('access validation failure makes no API call and releases the pending guard', async () => {
  const f = accessFixture(async () => { throw { errorFields: [{ name: 'reason' }] }; });
  await f.submit(f.render()); await f.submit(f.render());
  assert.equal(f.calls.length, 0); assert.equal(f.render().props.closable, true);
});

test('version drawer rejects stale history results after selection changes and dismissal', async () => {
  const old = deferred(), current = deferred();
  const f = statusViewFixture('components/ui/DocumentVersionDrawer.tsx', { '../../lib/api/rag': { ragApi: { getDocumentVersions: (id) => id === 'old' ? old.promise : current.promise } } });
  const props = { open: true, document: { id: 'old', filename: 'old.pdf' }, onClose() {} };
  f.render(f.module.default, props); f.commit();
  props.document = { id: 'new', filename: 'new.pdf' }; f.render(f.module.default, props); f.commit();
  current.resolve([{ id: 'new', filename: 'new.pdf', version: 2 }]); await tick();
  old.resolve([{ id: 'old', filename: 'old.pdf', version: 1 }]); await tick();
  const timeline = elements(f.render(f.module.default, props), (e) => e.type === antd.Timeline)[0];
  assert.match(textContent(timeline.props.items[0].children), /v\s*2/);
  props.open = false; f.render(f.module.default, props); f.commit();
  assert.equal(elements(f.render(f.module.default, props), (e) => e.type === antd.Timeline).length, 0);
});

test('version downloads guard duplicates and expose failed requests in the drawer', async () => {
  const request = deferred(); let calls = 0;
  const f = statusViewFixture('components/ui/DocumentVersionDrawer.tsx', { '../../lib/api/rag': { ragApi: { getDocumentVersions: async () => [{ id: 'd', version: 1, can_download: true }], downloadUploadedDocument: () => { calls++; return request.promise; } } } });
  const props = { open: true, document: { id: 'd', filename: 'doc.pdf' }, onClose() {} };
  f.render(f.module.default, props); f.commit(); await tick();
  const download = () => elements(elements(f.render(f.module.default, props), (e) => e.type === antd.Timeline)[0].props.items[0].children, (e) => e.type === antd.Button && e.props.children === 'Download')[0];
  const pending = download().props.onClick(); const repeated = download().props.onClick();
  assert.equal(calls, 1); assert.equal(download().props.loading, true);
  request.reject(new Error('Download denied')); await pending; await repeated;
  assert.equal(download().props.loading, false);
  assert.match(elements(f.render(f.module.default, props), (e) => e.type === antd.Alert)[0].props.description, /Download denied/);
});

test('audit copy controls are named and report success only after clipboard completion', async () => {
  let request = deferred();
  const host = hookHost();
  // Load with the deterministic hook host; no browser clipboard is accessed.
  const View = loadSource('components/views/AuditRecordDrawer.tsx', { react: host.react }, { navigator: { clipboard: { writeText: () => request.promise } }, setTimeout: () => 0 }).default;
  const props = { open: true, log: { id: 1, action: 'TEST', status: 'success', entry_hash: 'fixture-hash' }, onClose() {} };
  let tree = host.render(View, props);
  const copy = elements(tree, (e) => e.props['aria-label'] === 'Copy entry hash')[0]; assert.ok(copy);
  const pending = copy.props.onClick(); tree = host.render(View, props);
  assert.equal(elements(tree, (e) => e.props.role === 'status').length, 0);
  request.reject(new Error('Clipboard unavailable')); await pending;
  tree = host.render(View, props); assert.match(textContent(elements(tree, (e) => e.props.role === 'alert')[0]), /Unable to copy/);
  assert.equal(elements(tree, (e) => e.props.role === 'status').length, 0);
  request = deferred();
  const success = copy.props.onClick();
  assert.equal(elements(host.render(View, props), (e) => e.props.role === 'status').length, 0);
  request.resolve(); await success;
  assert.match(textContent(elements(host.render(View, props), (e) => e.props.role === 'status')[0]), /Copied to clipboard/);
});


test('dismissing a version drawer prevents an outstanding preview from opening later', async () => {
  const response = deferred(); let opened = 0, urls = 0;
  const f = statusViewFixture('components/ui/DocumentVersionDrawer.tsx', {
    '../../lib/api/rag': { ragApi: { getDocumentVersions: async () => [{ id: 'd', version: 1 }] } }
  }, { fetch: () => response.promise, window: { URL: { createObjectURL() { urls++; return 'fixture'; } }, open() { opened++; } } });
  const props = { open: true, document: { id: 'd', filename: 'doc.pdf' }, onClose() {} };
  f.render(f.module.default, props); f.commit(); await tick();
  const timeline = elements(f.render(f.module.default, props), (e) => e.type === antd.Timeline)[0];
  const preview = elements(timeline.props.items[0].children, (e) => e.type === antd.Button && e.props.children === 'Preview')[0];
  const pending = preview.props.onClick();
  props.open = false; f.render(f.module.default, props); f.commit();
  response.resolve({ ok: true, blob: async () => ({}) }); await pending;
  assert.equal(opened, 0); assert.equal(urls, 0);
});

const documentViewProps = { documents: [], loading: false, error: null, file: null, uploading: false, uploadSuccess: null, uploadError: null, search: '', status: '', type: '', setSearch() {}, setStatus() {}, setType() {}, onFile() {}, onUpload() {}, onRefresh() {}, onReindex() {}, onDelete() {}, reindexing: null, deleting: null };
function documentsFixture(api = {}) {
  return statusViewFixture('components/views/DocumentsView.tsx', {
    '../../lib/api/rag': { ragApi: { listGeneratedDocuments: async () => [], ...api } },
    '../../lib/api/auth': { authApi: { listDepartments: async () => [] } },
    '../ui/DocumentVersionDrawer': component('DocumentVersionDrawer'),
    '../ui/AccessRequestModal': component('AccessRequestModal')
  });
}
function documentTables(f, props = documentViewProps) {
  const tree = f.render(f.module.default, props);
  const tabs = elements(tree, n => Array.isArray(n.props.items) && n.props.items.some(i => i.key === 'source'))[0];
  return tabs.props.items.map(item => elements(item.children, n => Array.isArray(n.props.columns))[0]);
}
test('document loading, failure, filtered empty and unknown metadata stay distinct', async () => {
  const f = documentsFixture();
  f.render(f.module.default, documentViewProps); f.commit(); await tick();
  for (const [extra, expected] of [[{ loading: true }, 'Loading authorized documents…'], [{ error: 'offline' }, 'Documents could not be loaded.'], [{ documents: [{ id: 'a', filename: 'a.pdf' }], search: 'b' }, 'No documents match the current filters.'], [{}, 'No authorized documents yet.']]) {
    const table = documentTables(f, { ...documentViewProps, ...extra })[0];
    assert.equal(table.props.locale.emptyText.props.description, expected);
  }
  const table = documentTables(f)[0];
  const status = table.props.columns.find(c => c.dataIndex === 'status').render(undefined);
  assert.equal(status.props.color, 'default'); assert.match(textContent(status), /NOT REPORTED/);
  const identity = table.props.columns[0].render('a.pdf', { id: 'a', filename: 'a.pdf' });
  assert.match(textContent(identity), /Version not reported/); assert.doesNotMatch(textContent(identity), /Latest/);
});
test('generated report refresh ignores an older success after a newer failure', async () => {
  const old = deferred(), recent = deferred(); let calls = 0;
  const f = documentsFixture({ listGeneratedDocuments: () => ++calls === 1 ? old.promise : recent.promise });
  let tree = f.render(f.module.default, documentViewProps); f.commit(); await tick();
  elements(tree, n => textContent(n) === 'Refresh' && typeof n.props.onClick === 'function')[0].props.onClick();
  recent.reject(new Error('new failure')); await tick(); old.resolve([{ id: 'old', filename: 'old.pdf' }]); await tick();
  assert.equal(documentTables(f)[1].props.dataSource.length, 0);
  tree = f.render(f.module.default, documentViewProps); assert.ok(elements(tree, n => n.props.value === 'Unavailable').length);
});
test('document download prevents duplicates and reports failure inline', async () => {
  const request = deferred(); let calls = 0;
  const f = documentsFixture({ downloadUploadedDocument: () => { calls++; return request.promise; } });
  const d = { id: 'd', filename: 'd.pdf', can_download: true };
  const table = documentTables(f)[0];
  const actions = table.props.columns.find(c => c.key === 'actions').render(null, d);
  const button = elements(actions, n => n.props['aria-label'] === 'Download d.pdf')[0];
  const pending = button.props.onClick(); button.props.onClick(); assert.equal(calls, 1);
  assert.match(textContent(f.render(f.module.default, documentViewProps)), /Preparing document action/);
  request.reject(new Error('download unavailable')); await pending;
  assert.ok(elements(f.render(f.module.default, documentViewProps), n => n.props.role === 'alert' && n.props.description === 'download unavailable').length);
});
test('knowledge form guards pending keyboard submissions and distinguishes load failure', () => {
  let calls = 0;
  const f = statusViewFixture('components/views/KnowledgeBaseView.tsx');
  const props = { documents: [{ id: 'd', filename: 'd.pdf' }], loading: false, error: null, query: 'question', topK: 5, result: null, queryError: null, searching: true, onSearch() { calls++; } };
  let tree = f.render(f.module.default, props);
  elements(tree, n => n.type === 'form')[0].props.onSubmit({ preventDefault() {} });
  elements(tree, n => n.props['aria-label'] === 'Question for authorized documents')[0].props.onKeyDown({ key: 'Enter', preventDefault() {} });
  assert.equal(calls, 0); assert.ok(elements(tree, n => n.props.role === 'status').length);
  tree = f.render(f.module.default, { ...props, searching: false, error: 'offline', documents: [] });
  assert.ok(elements(tree, n => n.props.description?.includes?.('Documents could not be loaded')).length);
});
test('knowledge sources expose actual version and identity and export uses answer scope', async () => {
  let payload;
  const f = statusViewFixture('components/views/KnowledgeBaseView.tsx', { '../../lib/api/rag': { ragApi: { generateReport: async p => { payload = p; return { id: 'r', filename: 'r.pdf' }; }, downloadGeneratedDocument: async () => {} } } });
  const props = { documents: [{ id: 'other', filename: 'other.pdf' }], query: 'q', topK: 5, selectedDocId: 'other', result: { grounded: true, query: 'q', answer: 'supported', sources: [{ document_id: 'source', filename: 'inspection.pdf', version: 2, pages: [3] }] } };
  const tree = f.render(f.module.default, props);
  assert.match(textContent(tree), /Version\s+2/); assert.match(textContent(tree), /source/);
  await elements(tree, n => n.props.onClick && textContent(n) === 'Generate report')[0].props.onClick();
  assert.equal(payload.document_id, 'source');
});

test('document-list refresh rejects stale responses in the actual workspace', async () => {
  const f = homeFixture({ user: { id: 1, role: 'admin' }, loading: false });
  const old = deferred(), recent = deferred();
  f.responses['rag.listDocuments'] = old.promise;
  f.render(); f.host.commit(); await tick();
  const shell = elements(f.render(), n => n.type.displayName === 'AppShell')[0];
  shell.props.setActiveTab('documents');
  f.render(); f.host.commit();
  f.responses['rag.listDocuments'] = recent.promise;
  const view = elements(f.render(), n => n.type.displayName === 'DocumentsView')[0];
  view.props.onRefresh();
  recent.resolve([{ id: 'recent', filename: 'recent.pdf' }]); await tick();
  old.resolve([{ id: 'old', filename: 'old.pdf' }]); await tick();
  assert.equal(elements(f.render(), n => n.type.displayName === 'DocumentsView')[0].props.documents[0].id, 'recent');
});
test('ambiguous answer sources cannot broaden report export to the current document filter', async () => {
  let calls = 0;
  const f = statusViewFixture('components/views/KnowledgeBaseView.tsx', { '../../lib/api/rag': { ragApi: { generateReport: async () => { calls++; } } } });
  const props = { documents: [], query: 'q', topK: 5, selectedDocId: 'unrelated', result: { grounded: true, query: 'q', answer: 'answer', sources: [{ document_id: 'a' }, { document_id: 'b' }] } };
  const tree = f.render(f.module.default, props);
  const exportButton = elements(tree, n => n.props.onClick && textContent(n) === 'Generate report')[0];
  assert.equal(exportButton.props.disabled, true); await exportButton.props.onClick(); assert.equal(calls, 0);
});
test('permission details reject responses from an earlier document selection', async () => {
  const old = deferred(), current = deferred();
  const f = documentsFixture({ listPermissions: id => id === 'a' ? old.promise : current.promise });
  const actions = d => documentTables(f)[0].props.columns.find(c => c.key === 'actions').render(null, d);
  const first = elements(actions({ id: 'a', filename: 'a.pdf', can_share: true }), n => n.props['aria-label'] === 'Manage access for a.pdf')[0].props.onClick();
  const second = elements(actions({ id: 'b', filename: 'b.pdf', can_share: true }), n => n.props['aria-label'] === 'Manage access for b.pdf')[0].props.onClick();
  current.resolve([{ id: 2, permission: 'READ' }]); await second;
  old.resolve([{ id: 1, permission: 'READ' }]); await first;
  const table = elements(f.render(f.module.default, documentViewProps), n => Array.isArray(n.props.columns) && n.props.pagination === false)[0];
  assert.equal(table.props.dataSource[0].id, 2);
});
test('knowledge scope changes reject an in-flight answer and allow a new request', async () => {
  const f = homeFixture({ user: { id: 1, role: 'admin' }, loading: false });
  f.responses['rag.listDocuments'] = [{ id: 'a', filename: 'a.pdf' }, { id: 'b', filename: 'b.pdf' }];
  f.render(); f.host.commit(); await tick();
  elements(f.render(), n => n.type.displayName === 'AppShell')[0].props.setActiveTab('rag');
  f.render(); f.host.commit(); await tick();
  const view = () => elements(f.render(), n => n.type.displayName === 'KnowledgeBaseView')[0];
  view().props.setQuery('asset question'); f.render();
  const old = deferred(); f.responses['rag.askDocument'] = old.promise;
  const pending = view().props.onSearch();
  view().props.setSelectedDocId('b'); f.render(); f.host.commit();
  old.resolve({ query: 'asset question', answer: 'old answer', grounded: true, sources: [] }); await pending;
  assert.equal(view().props.result, null); assert.equal(view().props.searching, false);
  f.responses['rag.askDocument'] = { query: 'asset question', answer: 'new answer', grounded: false, sources: [] };
  await view().props.onSearch(); assert.equal(view().props.result.answer, 'new answer');
});

test('history distinguishes loading and failure and keeps undated records accessible', () => {
  const f = statusViewFixture('components/views/HistoryView.tsx');
  const props = { conversations: [], sandboxHistory: [], knowledgeHistory: [], conversationsLoading: true, conversationsError: null };
  let tree = f.render(f.module.default, props);
  assert.ok(elements(tree, n => n.props.role === 'status').length);
  assert.ok(elements(tree, n => n.props.description === 'Conversation history is loading.').length);
  tree = f.render(f.module.default, { ...props, conversationsLoading: false, conversationsError: 'offline' });
  assert.ok(elements(tree, n => n.props.role === 'alert' && n.props.description === 'offline').length);
  tree = f.render(f.module.default, { ...props, conversationsLoading: false, conversations: [{ id: 'a', title: 'Undated record' }] });
  assert.ok(elements(tree, n => n.props.role === 'button' && n.props['aria-label'].includes('Undated record')).length);
});
test('rapid conversation selection ignores stale details and displays the selected failure', async () => {
  const f = homeFixture({ user: { id: 1, role: 'admin' }, loading: false });
  f.render(); f.host.commit(); await tick();
  elements(f.render(), n => n.type.displayName === 'AppShell')[0].props.setActiveTab('chat');
  f.render(); f.host.commit(); await tick();
  const sidebar = () => elements(f.render(), n => n.type.displayName === 'ChatSidebar')[0];
  const old = deferred(), recent = deferred();
  f.responses['chat.getConversation'] = old.promise; const first = sidebar().props.onSelectConversation('a');
  f.responses['chat.getConversation'] = recent.promise; const second = sidebar().props.onSelectConversation('b');
  recent.resolve({ messages: [{ id: 'new', role: 'assistant', content: 'new partial answer', timestamp: '2026-01-01', metadata: { agent_state: 'PARTIAL' } }] }); await second; await tick();
  old.resolve({ messages: [{ id: 'old', role: 'assistant', content: 'old answer', timestamp: '2026-01-01' }] }); await first; await tick();
  const tree = f.render(); const text = textContent(tree); assert.equal(elements(tree, n => n.type.displayName === 'SafeMarkdown')[0].props.content, 'new partial answer'); assert.doesNotMatch(text, /old answer/); assert.match(text, /Unable to complete/);
});
test('assistant false success is displayed as incomplete and submissions are deduplicated', async () => {
  const f = homeFixture({ user: { id: 1, role: 'admin' }, loading: false });
  f.render(); f.host.commit(); await tick();
  elements(f.render(), n => n.type.displayName === 'AppShell')[0].props.setActiveTab('chat');
  f.render(); f.host.commit(); await tick();
  elements(f.render(), n => n.props['aria-label'] === 'Ask AEGIS')[0].props.onChange({ target: { value: 'question' } });
  const request = deferred(); f.responses['chat.sendMessageStream'] = request.promise;
  const form = elements(f.render(), n => n.type === 'form')[0];
  const pending = form.props.onSubmit({ preventDefault() {} }); form.props.onSubmit({ preventDefault() {} });
  assert.equal(f.calls.filter(c => c === 'chat.sendMessageStream').length, 1);
  request.resolve({ success: false, answer: 'partial response', verification: 'UNVERIFIED', sources: [], metadata: {} }); await pending; await tick();
  assert.equal(elements(f.render(), n => n.type.displayName === 'SafeMarkdown')[0].props.content, 'partial response'); assert.match(textContent(f.render()), /Unable to complete/);
});
test('approval submissions guard duplicates, retain execution failure and reset after errors', async () => {
  const pending = deferred(); let calls = 0;
  const f = statusViewFixture('components/views/ApprovalsView.tsx', { '../../lib/api/approvals': { approvalsApi: { approve: () => { calls++; return pending.promise; }, listPending: async () => ({ approvals: [] }), getById: async () => ({ approval: { id: 'a', status: 'WAITING_FOR_HUMAN' } }) } } });
  const modal = () => elements(f.render(f.module.default, { initialApprovalId: 'a' }), n => n.type === antd.Modal && n.props.okText === 'Confirm & Resume Execution')[0];
  const first = modal().props.onOk(); modal().props.onOk(); assert.equal(calls, 1);
  assert.equal(modal().props.keyboard, false); assert.equal(modal().props.cancelButtonProps.disabled, true);
  pending.reject(new Error('backend unavailable')); await first;
  const tree = f.render(f.module.default, { initialApprovalId: 'a' });
  assert.ok(elements(tree, n => n.props.role === 'alert' && n.props.description === 'backend unavailable').length);
  assert.equal(modal().props.cancelButtonProps.disabled, false);
});
test('execution panel reports pending approval without claiming completion or invented telemetry', () => {
  const f = statusViewFixture('components/views/LiveExecutionPanel.tsx');
  const tree = f.render(f.module.default, { status: 'success', executionEvents: [{ event_type: 'WAITING_FOR_HUMAN' }] });
  assert.match(textContent(tree), /Awaiting approval/); assert.doesNotMatch(textContent(tree), /Execution Completed/);
  assert.match(textContent(tree), /Execution ID not reported/); assert.match(textContent(tree), /Duration not reported/);
  assert.equal(elements(tree, n => n.props['aria-label'] === 'Expand execution details')[0].props['aria-expanded'], false);
});
test('late assistant responses cannot replace a newly selected conversation', async () => {
  const f = homeFixture({ user: { id: 1, role: 'admin' }, loading: false });
  f.render(); f.host.commit(); await tick();
  elements(f.render(), n => n.type.displayName === 'AppShell')[0].props.setActiveTab('chat');
  f.render(); f.host.commit(); await tick();
  elements(f.render(), n => n.props['aria-label'] === 'Ask AEGIS')[0].props.onChange({ target: { value: 'old query' } });
  const request = deferred(); f.responses['chat.sendMessageStream'] = request.promise;
  elements(f.render(), n => n.type === 'form')[0].props.onSubmit({ preventDefault() {} });
  f.responses['chat.getConversation'] = { messages: [{ id: 'b', role: 'user', content: 'selected conversation', timestamp: '2026-01-01' }] };
  elements(f.render(), n => n.type.displayName === 'ChatSidebar')[0].props.onSelectConversation('b'); await tick();
  request.resolve({ success: true, session_id: 'a', answer: 'stale answer', sources: [] }); await tick();
  assert.equal(elements(f.render(), n => n.type.displayName === 'ChatSidebar')[0].props.activeSessionId, 'b');
  assert.match(textContent(f.render()), /selected conversation/); assert.doesNotMatch(textContent(f.render()), /stale answer/);
});
test('approval detail selection rejects stale data and keeps a current detail error visible', async () => {
  const first = deferred(), second = deferred();
  const f = statusViewFixture('components/views/ApprovalsView.tsx', { '../../lib/api/approvals': { approvalsApi: { listPending: async () => ({ approvals: [] }), getById: id => id === 'a' ? first.promise : second.promise } } });
  f.render(f.module.default, { initialApprovalId: 'a' }); f.commit(); await tick();
  f.render(f.module.default, { initialApprovalId: 'b' }); f.commit();
  f.render(f.module.default, { initialApprovalId: 'b' }); f.commit();
  second.reject(new Error('selected detail unavailable')); await tick();
  first.resolve({ approval: { id: 'a', status: 'APPROVED' } }); await tick();
  const tree = f.render(f.module.default, { initialApprovalId: 'b' });
  assert.ok(elements(tree, n => n.props.description === 'selected detail unavailable').length);
});
test('recorded approval outcome stays visible when detail refresh fails', async () => {
  const f = statusViewFixture('components/views/ApprovalsView.tsx', { '../../lib/api/approvals': { approvalsApi: { approve: async () => ({ success: true, status: 'APPROVED', execution: { status: 'FAILED' } }), getById: async () => { throw new Error('refresh unavailable'); }, listPending: async () => ({ approvals: [] }) } } });
  const tree = f.render(f.module.default, { initialApprovalId: 'a' });
  await elements(tree, n => n.type === antd.Modal && n.props.okText === 'Confirm & Resume Execution')[0].props.onOk(); await tick();
  const updated = f.render(f.module.default, { initialApprovalId: 'a' });
  const banner = elements(updated, n => n.props.title === 'Decision Recorded: APPROVED')[0];
  assert.equal(banner.props.type, 'warning'); assert.match(textContent(banner.props.description), /FAILED/);
  assert.ok(elements(updated, n => n.props.description === 'refresh unavailable').length);
});
test('selecting history during retrieval preserves the chosen details and exposes missing details', async () => {
  const f = homeFixture({ user: { id: 1, role: 'admin' }, loading: false });
  f.render(); f.host.commit(); await tick();
  const shell = () => elements(f.render(), n => n.type.displayName === 'AppShell')[0];
  shell().props.setActiveTab('rag'); f.render(); f.host.commit(); await tick();
  const view = () => elements(f.render(), n => n.type.displayName === 'KnowledgeBaseView')[0];
  view().props.setQuery('running query');
  const request = deferred(); f.responses['rag.askDocument'] = request.promise;
  const pending = view().props.onSearch();
  view().props.onSelectHistory({ query: 'chosen history', response: null });
  request.resolve({ query: 'running query', answer: 'late result' }); await pending;
  assert.equal(view().props.query, 'chosen history'); assert.equal(view().props.result, null);
  assert.match(view().props.queryError, /Details are unavailable/);
});
test('assistant follow-scroll respects reading position and reduced motion', async () => {
  const calls = [];
  const f = homeFixture({ user: { id: 1, role: 'admin' }, loading: false }, { window: { matchMedia: () => ({ matches: true }) } });
  f.render(); f.host.commit(); await tick();
  elements(f.render(), n => n.type.displayName === 'AppShell')[0].props.setActiveTab('chat');
  f.render(); f.host.commit(); await tick();
  f.responses['chat.getConversation'] = { messages: [{ id: 'm', role: 'user', content: 'message', timestamp: '2026-01-01' }] };
  const select = () => elements(f.render(), n => n.type.displayName === 'ChatSidebar')[0].props.onSelectConversation('s');
  select(); await tick();
  let tree = f.render();
  elements(tree, n => n.props.ref && n.type === 'div')[0].props.ref.current = { scrollIntoView: options => calls.push(options) };
  const scroll = elements(tree, n => typeof n.props.onScroll === 'function')[0];
  scroll.props.onScroll({ currentTarget: { scrollHeight: 1000, scrollTop: 0, clientHeight: 200 } });
  f.host.commit(); assert.equal(calls.length, 0);
  scroll.props.onScroll({ currentTarget: { scrollHeight: 1000, scrollTop: 800, clientHeight: 200 } });
  select(); await tick(); f.render(); f.host.commit();
  assert.equal(calls.at(-1).behavior, 'auto');
});

async function assistantPresentationFixture(message = {}) {
  const f = homeFixture({ user: { id: 1, role: 'admin' }, loading: false });
  f.render(); f.host.commit(); await tick();
  elements(f.render(), n => n.type.displayName === 'AppShell')[0].props.setActiveTab('chat');
  f.render(); f.host.commit(); await tick();
  f.responses['chat.getConversation'] = { messages: [{ id: 'answer', role: 'assistant', content: 'Answer', timestamp: '2026-01-01', ...message }] };
  await elements(f.render(), n => n.type.displayName === 'ChatSidebar')[0].props.onSelectConversation('session');
  await tick();
  return f.render();
}

test('assistant retrieval usage does not assert grounding or verified success', async () => {
  const tree = await assistantPresentationFixture({ rag_used: true, verification: 'UNVERIFIED' });
  assert.match(textContent(tree), /Retrieved sources — inspect evidence support/);
  assert.match(textContent(tree), /Used — support assessed separately/);
  assert.doesNotMatch(textContent(tree), /Grounded/);
  const status = elements(tree, n => n.props.className === 'aegis-assistant-response-status')[0];
  assert.ok(elements(status, n => n.props['aria-hidden'] === 'true' && n.props.className.includes('text-slate-400')).length);
  assert.equal(elements(status, n => /emerald|success/.test(n.props.className || '')).length, 0);
});

test('assistant conflicting and unknown evidence retain caution or neutral presentation', async () => {
  for (const [metadata, label, color] of [
    [{ evidence_state: 'EVIDENCE_CONFLICTING' }, 'Conflicting evidence — review limitations', 'text-amber-400'],
    [{}, 'Evidence support not reported', 'text-slate-400'],
  ]) {
    const tree = await assistantPresentationFixture({ metadata });
    const status = elements(tree, n => n.props.className === 'aegis-assistant-response-status')[0];
    assert.match(textContent(status), new RegExp(label));
    assert.ok(elements(status, n => n.props['aria-hidden'] === 'true' && n.props.className.includes(color)).length);
    assert.equal(elements(status, n => /emerald|success/.test(n.props.className || '')).length, 0);
  }
});

test('assistant locality is unknown and long sources retain scoped readable wrapping', async () => {
  const filename = 'inspection_' + 'long_asset_name_'.repeat(20) + '.pdf';
  const tree = await assistantPresentationFixture({ sources: [{ filename, page_number: 2, text: 'Returned passage' }], rag_used: true });
  assert.match(textContent(tree), /Inference locality not reported/);
  assert.doesNotMatch(textContent(tree), /\bLOCAL\b/);
  const sources = elements(tree, n => (n.props.className || '').includes('aegis-assistant-sources'))[0];
  assert.ok(textContent(sources).includes(filename));
  assert.match(textContent(sources), /Page\s+2/);
  assert.ok(elements(tree, n => (n.props.className || '').includes('aegis-assistant-session-header')).length);
  const css = fs.readFileSync(path.join(root, 'app/globals.css'), 'utf8');
  assert.match(css, /\.aegis-assistant-view \.aegis-assistant-sources :is\(span, p, summary\) \{[^}]*overflow-wrap: anywhere;[^}]*font-size: var\(--font-size-metadata\)/);
  assert.match(css, /\.aegis-assistant-view \.aegis-assistant-session-header \{[^}]*flex-wrap: wrap/);
});

test('successful and explicitly partial answers use the same safe Markdown renderer', async () => {
  const content = '# Answer\n\n```python\nprint(1)\n```\n\n[unsafe](javascript:alert(1))';
  for (const metadata of [{}, { agent_state: 'PARTIAL' }]) {
    const tree = await assistantPresentationFixture({ content, metadata });
    const markdown = elements(tree, n => n.type.displayName === 'SafeMarkdown');
    assert.equal(markdown.length, 1); assert.equal(markdown[0].props.content, content);
    if (metadata.agent_state) assert.match(textContent(tree), /partial answer returned/);
  }
});

test('failed answerless requests do not fabricate Markdown and retain plain diagnostics', async () => {
  const detail = '**diagnostic** <script>bad</script>';
  const tree = await assistantPresentationFixture({ content: '', error_detail: detail });
  assert.equal(elements(tree, n => n.type.displayName === 'SafeMarkdown').length, 0);
  assert.match(textContent(tree), /Request diagnostics/);
  assert.ok(elements(tree, n => n.type === 'p' && textContent(n) === detail).length);
});

test('transport failure has one primary alert, remains plain text, and preserves existing fallback', async () => {
  const f = homeFixture({ user: { id: 1, role: 'admin' }, loading: false });
  f.render(); f.host.commit(); await tick();
  elements(f.render(), n => n.type.displayName === 'AppShell')[0].props.setActiveTab('chat');
  f.render(); f.host.commit(); await tick();
  elements(f.render(), n => n.props['aria-label'] === 'Ask AEGIS')[0].props.onChange({ target: { value: 'question' } });
  f.failures['chat.sendMessageStream'] = '**network failed**'; f.failures['chat.sendMessage'] = '**network failed**';
  elements(f.render(), n => n.type === 'form')[0].props.onSubmit({ preventDefault() {} }); await tick();
  const tree = f.render();
  assert.equal(elements(tree, n => n.props.role === 'alert').length, 1);
  assert.equal(elements(tree, n => n.type.displayName === 'SafeMarkdown').length, 0);
  assert.equal(elements(tree, n => n.type === 'p' && textContent(n) === '**network failed**').length, 1);
  assert.equal(f.calls.filter(x => x === 'chat.sendMessageStream').length, 1);
  assert.equal(f.calls.filter(x => x === 'chat.sendMessage').length, 1);
});

test('response sources retain separate passages for identical filename and page records', async () => {
  const sources = [{ filename: 'asset.pdf', page_number: 3, text: 'First passage' }, { filename: 'asset.pdf', page_number: 3, text: 'Conflicting passage' }];
  for (const metadata of [{}, { agent_state: 'PARTIAL' }]) {
    const tree = await assistantPresentationFixture({ content: 'Answer', sources, metadata });
    assert.match(textContent(tree), /First passage/); assert.match(textContent(tree), /Conflicting passage/);
    assert.ok(elements(tree, n => n.type === 'span' && textContent(n) === 'asset.pdf').length >= 2);
    assert.match(textContent(tree), /Page\s+3/);
  }
});

test('ambiguous restored failure text remains diagnostic and empty partial responses claim no answer', async () => {
  const ambiguous = await assistantPresentationFixture({ content: '**Failure message**', metadata: { agent_state: 'FAILED' } });
  assert.equal(elements(ambiguous, n => n.type.displayName === 'SafeMarkdown').length, 0);
  const empty = await assistantPresentationFixture({ content: '', metadata: { agent_state: 'PARTIAL' } });
  assert.equal(elements(empty, n => n.type.displayName === 'SafeMarkdown').length, 0);
  assert.doesNotMatch(textContent(empty), /partial answer returned/);
});

test('partial answer Markdown preserves tables and code while rejecting HTML and unsafe links', async () => {
  const content = '# Partial\n\n| Source | Page |\n| --- | --- |\n| asset.pdf | 3 |\n\n```python\nprint(1)\n```\n\n[unsafe](javascript:alert(1))\n\n<script>alert(1)</script>';
  const tree = await assistantPresentationFixture({ content, metadata: { agent_state: 'PARTIAL' } });
  const props = elements(tree, n => n.type.displayName === 'SafeMarkdown')[0].props;
  const markdown = await import('react-markdown'), gfm = await import('remark-gfm');
  const Markdown = loadSource('components/ui/SafeMarkdown.tsx', { 'react-markdown': markdown, 'remark-gfm': gfm }).default;
  const html = require('react-dom/server').renderToStaticMarkup(require('react').createElement(Markdown, props));
  assert.match(html, /<h2[^>]*>Partial/); assert.match(html, /<table>/); assert.match(html, /<pre/);
  assert.doesNotMatch(html, /<h1(?:>|\s)|<script|href="javascript:/);
});

async function composerFixture() {
  const f = homeFixture({ user: { id: 1, role: 'admin' }, loading: false });
  f.render(); f.host.commit(); await tick();
  elements(f.render(), n => n.type.displayName === 'AppShell')[0].props.setActiveTab('chat');
  f.render(); f.host.commit(); await tick();
  return { ...f, input: () => elements(f.render(), n => n.props['aria-label'] === 'Ask AEGIS')[0] };
}

test('composer respects IME composition and Shift+Enter but sends ordinary Enter once', async () => {
  const f = await composerFixture(); f.input().props.onChange({ target: { value: 'question' } });
  const pending = deferred(); f.responses['chat.sendMessageStream'] = pending.promise;
  let prevented = 0;
  const event = (extra = {}) => ({ key: 'Enter', shiftKey: false, nativeEvent: {}, preventDefault() { prevented++; }, ...extra });
  f.input().props.onCompositionStart(); f.input().props.onKeyDown(event());
  elements(f.render(), n => n.type === 'form')[0].props.onSubmit({ preventDefault() {} });
  f.input().props.onCompositionEnd();
  f.input().props.onKeyDown(event({ nativeEvent: { isComposing: true } }));
  f.input().props.onKeyDown(event({ nativeEvent: { keyCode: 229 } }));
  f.input().props.onKeyDown(event({ shiftKey: true }));
  assert.equal(f.calls.filter(x => x === 'chat.sendMessageStream').length, 0); assert.equal(prevented, 0);
  f.input().props.onKeyDown(event()); f.input().props.onKeyDown(event());
  assert.equal(f.calls.filter(x => x === 'chat.sendMessageStream').length, 1);
  assert.equal(f.input().props.disabled, true); assert.match(textContent(f.render()), /Input is disabled while the request runs/);
  pending.resolve({ success: true, answer: 'answer', sources: [] }); await tick();
  assert.equal(f.input().props.disabled, false); assert.match(textContent(f.render()), /Shift\+Enter/);
});

test('composer exposes the preserved character limit and accessible limit feedback', async () => {
  const f = await composerFixture(); f.input().props.onChange({ target: { value: 'x'.repeat(1005) } });
  assert.equal(f.input().props.value.length, 1000); assert.equal(f.input().props.maxLength, 1000);
  const limit = elements(f.render(), n => n.props.id === 'aegis-composer-limit')[0];
  assert.match(textContent(limit), /limit reached/); assert.equal(limit.props['aria-live'], 'polite');
  assert.ok(f.input().props['aria-describedby'].includes(limit.props.id));
  f.input().props.onChange({ target: { value: 'shorter' } }); assert.doesNotMatch(textContent(f.render()), /limit reached/);
});

test('conversation and document filters retain independent values across tab changes', async () => {
  const f = await composerFixture();
  const shell = () => elements(f.render(), n => n.type.displayName === 'AppShell')[0];
  const history = () => elements(f.render(), n => n.type.displayName === 'ChatSidebar')[0];
  history().props.setSearchQuery('conversation title'); shell().props.setActiveTab('documents');
  const documents = () => elements(f.render(), n => n.type.displayName === 'DocumentsView')[0];
  assert.equal(documents().props.search, ''); documents().props.setSearch('document name');
  shell().props.setActiveTab('chat'); assert.equal(history().props.searchQuery, 'conversation title');
  shell().props.setActiveTab('documents'); assert.equal(documents().props.search, 'document name');
});

test('history retains full titles, selected labels and truthful missing timestamps', () => {
  const f = statusViewFixture('components/views/ChatSidebar.tsx');
  const title = 'Very long conversation title '.repeat(10);
  const tree = f.render(f.module.default, { conversations: [{ id: 'a', title, created_at: 'invalid' }], activeSessionId: 'a', loading: false, error: null, searchQuery: '' });
  assert.ok(textContent(tree).includes(title)); assert.match(textContent(tree), /Selected/); assert.match(textContent(tree), /Time unavailable/);
  const button = elements(tree, n => n.type === 'button' && n.props['aria-current'] === 'true')[0];
  assert.equal(button.props['aria-label'], `Open conversation: ${title}`);
});

test('demo dashboard uses its navigation title and keeps unreported runtime and role unknown', () => {
  const tree = Dashboard({ ...dashboardProps, role: undefined, health: { status: 'ok', services: {} } });
  const title = elements(tree, n => n.type === antd.Typography.Title && n.props.level === 2)[0];
  assert.equal(textContent(title), 'Dashboard');
  assert.match(textContent(tree), /RUNTIME UNKNOWN/); assert.match(textContent(tree), /Role not reported/);
  assert.doesNotMatch(textContent(tree), /RUNTIME DEGRADED|RUNTIME ONLINE/);
});

test('user-management page matches its navigation name without changing admin controls', async () => {
  const f = homeFixture({ user: { id: 1, role: 'admin', username: 'Administrator' }, loading: false });
  f.render(); f.host.commit(); await tick();
  elements(f.render(), n => n.type.displayName === 'AppShell')[0].props.setActiveTab('access');
  const tree = f.render();
  assert.equal(textContent(elements(tree, n => n.type === 'h1')[0]), 'User Management');
  assert.match(textContent(tree), /Account overview/); assert.match(textContent(tree), /Provision Operator/);
});

// Redesign Phase 2: exercise the real trees without claiming browser layout.
test('redesigned landing preserves sign-in destinations and its five-step workflow', () => {
  const landing = homeFixture().render().type();
  const primary = elements(landing, (e) => e.type === 'a' && e.props.className === 'aegis-landing-cta')[0];
  assert.equal(primary.props.href, '/login');
  assert.equal(primary.props.style.background, 'var(--accent-primary)');
  const steps = elements(landing, (e) => e.type === 'ol')[0].props.children;
  assert.equal(steps.length, 5);
  assert.equal(elements(landing, (e) => e.type === 'h1').length, 1);
});

test('redesigned dashboard keeps actions wired and long model identities intact', () => {
  const destinations = [];
  let created = 0;
  const model = 'organisation/model-with-a-long-unbroken-identity:configured-version';
  const tree = Dashboard({ ...dashboardProps, activeModelName: model, onNavigate: (tab) => destinations.push(tab), onNewConversation: () => created++ });
  const title = elements(tree, (e) => e.type === antd.Typography.Title && e.props.children === model)[0];
  assert.equal(title.props.title, model);
  assert.equal(title.props.style.overflowWrap, 'anywhere');
  const actions = elements(tree, (e) => e.type === antd.Button);
  elements(tree, (e) => e.type === antd.Card && e.props.extra?.props.children === 'Open assistant')[0].props.extra.props.onClick();
  actions.find((e) => e.props.children === 'Upload document').props.onClick();
  actions.find((e) => e.props.children === 'New conversation').props.onClick();
  assert.deepEqual(destinations, ['chat', 'documents']);
  assert.equal(created, 1);
  assert.equal(elements(tree, (e) => e.type === antd.Statistic)[0].props.value, 0);
});

test('redesigned history filters long titles and retains keyboard destinations', () => {
  const f = statusViewFixture('components/views/HistoryView.tsx');
  const title = 'Long engineering conversation title '.repeat(8);
  const selected = [], destinations = [];
  const props = { conversations: [{ id: 'engineering', title, updated_at: new Date().toISOString() }], sandboxHistory: [], knowledgeHistory: [], conversationsLoading: false, conversationsError: null, onSelectConversation: id => selected.push(id), onNavigateTab: tab => destinations.push(tab) };
  let tree = f.render(f.module.default, props);
  const entry = elements(tree, e => e.props.role === 'button')[0];
  assert.equal(entry.props['aria-label'], `Open AI ASSISTANT: ${title}`);
  entry.props.onKeyDown({ key: 'Enter', preventDefault() {} });
  assert.deepEqual(selected, ['engineering']); assert.deepEqual(destinations, ['chat']);
  const search = elements(tree, e => e.type === antd.Input)[0];
  search.props.onChange({ target: { value: 'no matching conversation' } });
  tree = f.render(f.module.default, props);
  assert.equal(elements(tree, e => e.props.role === 'button').length, 0);
  assert.ok(elements(tree, e => e.type === antd.Empty).length);
});

test('redesigned approval queue preserves real pending counts and review selection', async () => {
  const request = { id: 'request-long-id', summary: 'Engineering review', status: 'WAITING_FOR_HUMAN', created_at: new Date().toISOString() };
  const f = statusViewFixture('components/views/ApprovalsView.tsx', { '../../lib/api/approvals': { approvalsApi: { listPending: async () => ({ approvals: [request] }), getById: async () => ({ approval: request }) } } });
  f.render(f.module.default, {}); f.commit(); await tick();
  let tree = f.render(f.module.default, {});
  const table = elements(tree, e => e.type === antd.Table)[0];
  assert.equal(table.props.dataSource[0].id, request.id);
  assert.equal(table.props.scroll.x, 960);
  const review = table.props.columns.find(c => c.key === 'actions').render(null, request);
  assert.equal(textContent(review), 'Review');
  const button = elements(review, e => e.type === antd.Button)[0];
  button.props.onClick({ stopPropagation() {} });
  tree = f.render(f.module.default, {});
  assert.equal(elements(tree, e => e.type === antd.Drawer)[0].props.open, true);
  assert.equal(elements(tree, e => e.type === antd.Statistic)[0].props.value, 1);
});

test('redesigned settings preserves password updates, pending feedback and submission wiring', () => {
  const f = statusViewFixture('components/views/SettingsView.tsx', { '../../lib/api/auth': { authApi: { listDepartments: async () => [] } } });
  const updates = []; let submitted = 0;
  const props = { passwordForm: { old_password: 'fixture-old', new_password: 'fixture-new', confirm_password: '' }, setPasswordForm: value => updates.push(value), onSubmit: () => submitted++, loading: true, success: null, error: 'Fixture validation error' };
  const tree = f.render(f.module.default, props);
  const inputs = elements(tree, e => e.type === antd.Input.Password);
  assert.equal(inputs.length, 3);
  inputs[2].props.onChange({ target: { value: 'fixture-confirm' } });
  assert.equal(updates[0].old_password, props.passwordForm.old_password);
  assert.equal(updates[0].new_password, props.passwordForm.new_password);
  assert.equal(updates[0].confirm_password, 'fixture-confirm');
  elements(tree, e => e.type === antd.Form)[0].props.onFinish();
  assert.equal(submitted, 1);
  const button = elements(tree, e => e.type === antd.Button && e.props.htmlType === 'submit')[0];
  assert.equal(button.props.loading, true);
  assert.ok(elements(tree, e => e.type === antd.Alert && e.props.description === props.error).length);
});

// Phase 6: wording follows existing response data, not inferred guarantees.
test('dashboard labels attached references without asserting grounding and preserves empty branches', () => {
  const answer = Dashboard({ ...dashboardProps, latestMessage: { content: 'Fixture answer', sourceCount: 3 } });
  assert.match(textContent(answer), /3\s+source references attached/);
  assert.doesNotMatch(textContent(answer), /Grounded on/);
  const empty = Dashboard(dashboardProps);
  assert.ok(elements(empty, e => e.type === antd.Empty && e.props.description === 'Start a conversation to begin.').length);
  const existing = Dashboard({ ...dashboardProps, conversationCount: 2 });
  assert.ok(elements(existing, e => e.type === antd.Empty && e.props.description === 'Open the assistant to view your conversations.').length);
  const zero = Dashboard({ ...dashboardProps, latestMessage: { content: 'Fixture answer', sourceCount: 0 } });
  assert.doesNotMatch(textContent(zero), /source references attached/);
});

test('sandbox placeholder and pending feedback avoid protection guarantees', () => {
  const f = statusViewFixture('components/views/SandboxView.tsx', { '../../lib/api/sandbox': { sandboxApi: {} } });
  const props = { code: '', setCode() {}, executing: false, response: null, error: null, onExecute() {} };
  let tree = f.render(f.module.default, props);
  assert.ok(elements(tree, e => typeof e.props.placeholder === 'string' && e.props.placeholder.includes('Python execution workspace')).length);
  assert.doesNotMatch(textContent(tree), /Waiting for backend execution results/);
  tree = f.render(f.module.default, { ...props, executing: true });
  assert.match(textContent(tree), /Waiting for backend execution results…/);
  assert.doesNotMatch(textContent(tree), /Enforcing timeouts|system protection/);
});

test('approval missing metadata stays unreported while real step and expiration remain visible', async () => {
  for (const extra of [{}, { step_id: 'actual-step', expires_at: '2030-01-01T00:00:00Z' }]) {
    const detail = { id: 'a', status: 'WAITING_FOR_HUMAN', created_at: '2026-01-01T00:00:00Z', ...extra };
    const f = statusViewFixture('components/views/ApprovalsView.tsx', { '../../lib/api/approvals': { approvalsApi: { listPending: async () => ({ approvals: [] }), getById: async () => ({ approval: detail }) } } });
    f.render(f.module.default, { initialApprovalId: 'a' }); f.commit(); await tick();
    const tree = f.render(f.module.default, { initialApprovalId: 'a' });
    const content = textContent(tree);
    if (extra.step_id) {
      assert.match(content, /actual-step/);
      assert.ok(content.includes(new Date(extra.expires_at).toLocaleString()));
      assert.doesNotMatch(content, /Step not reported|Expiration not reported/);
    } else {
      assert.match(content, /Step not reported/); assert.match(content, /Expiration not reported/);
    }
    assert.doesNotMatch(content, /Step 5 \(HITL Gate\)|Standard timeout policy/);
    f.unmount();
  }
});

test('audit descriptions report events and hashes without inferring execution or genesis', () => {
  const descriptions = { SANDBOX_EXECUTION: 'Sandbox execution event recorded.', MODEL_INFERENCE: 'Model inference event recorded.', APPROVAL_APPROVED: 'Approval decision recorded.', APPROVAL_MODIFIED: 'Reviewer modifications recorded.' };
  for (const [action, expected] of Object.entries(descriptions)) {
    const f = statusViewFixture('components/views/AuditRecordDrawer.tsx');
    const props = { open: true, onClose() {}, log: { id: 1, action, status: 'success', entry_hash: 'fixture-entry' } };
    let tree = f.render(f.module.default, props);
    assert.ok(textContent(tree).includes(expected));
    assert.match(textContent(tree), /Entry hash reported/);
    assert.match(textContent(tree), /Previous hash not reported/);
    assert.match(textContent(tree), /fixture-entry/);
    assert.doesNotMatch(textContent(tree), /HMAC-SHA256 Linked|GENESIS_ROOT_HASH/);
    tree = f.render(f.module.default, { ...props, log: { ...props.log, previous_hash: 'fixture-previous' } });
    assert.match(textContent(tree), /fixture-previous/);
    assert.doesNotMatch(textContent(tree), /Previous hash not reported/);
  }
});

test('audit page describes recorded events without asserting locality or append-only enforcement', () => {
  const f = homeFixture({ user: { id: 1, role: 'admin' }, loading: false });
  elements(f.render(), e => e.type.displayName === 'AppShell')[0].props.setActiveTab('audit');
  const content = textContent(f.render());
  assert.match(content, /Recorded security and AI runtime events/);
  assert.doesNotMatch(content, /Append-only record of local/);
});
