def average_vibration(readings):
    if not readings:
        raise ValueError("No sensor readings provided")

    average = sum(readings) / len(readings)
    status = "ALERT" if average > 0.26 else "NORMAL"

    return average, status


readings = [0.21, 0.28, 0.31, 0.25]

average, status = average_vibration(readings)

print("Vibration readings:", readings)
print(f"Average vibration: {average:.3f} in/sec RMS")
print("Final status:", status)