"""Select the GTK file backend by the accessible label on the isolated X11 display."""

import os
import subprocess
import time

import gi

gi.require_version("Atspi", "2.0")
from gi.repository import Atspi  # noqa: E402

assert os.environ["GITHUB_ACTIONS"] == "true" and os.environ["DISPLAY"] == ":91"
Atspi.init()


def widgets(node):
    yield node
    for index in range(node.get_child_count()):
        child = node.get_child_at_index(index)
        if child:
            yield from widgets(child)


def print_widgets():
    desktop = Atspi.get_desktop(0)
    for index in range(desktop.get_child_count()):
        app = desktop.get_child_at_index(index)
        for number in range(app.get_child_count()):
            window = app.get_child_at_index(number)
            if window.get_name() == "Print":
                return list(widgets(window))
    return []


def click(widget):
    box = widget.get_extents(Atspi.CoordType.SCREEN)
    assert box.width > 0 and box.height > 0
    print("Selecting", widget.get_name(), widget.get_role_name(), box.x, box.y)
    subprocess.run(["xdotool", "mousemove", "--sync", str(box.x + box.width // 2),
                    str(box.y + box.height // 2), "click", "1"], check=True, timeout=3)


for _ in range(20):
    items = print_widgets()
    printer = next((item for item in items if item.get_name() == "Print to File"), None)
    if printer:
        break
    time.sleep(0.2)
else:
    raise RuntimeError("GTK file printer missing: " + str([(it.get_role_name(), it.get_name()) for it in items]))

click(printer)
for _ in range(20):
    time.sleep(0.2)
    items = print_widgets()
    button = next((it for it in items if it.get_role() == Atspi.Role.PUSH_BUTTON
                   and it.get_name() == "Print" and it.get_state_set().contains(Atspi.StateType.SENSITIVE)), None)
    if button:
        print("File destination", [it.get_name() for it in items if ".pdf" in (it.get_name() or "")])
        click(button)
        break
else:
    raise RuntimeError("Print button unavailable: " + str([(it.get_role_name(), it.get_name()) for it in items]))
