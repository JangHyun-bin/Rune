import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { nativePointerDrag } from "./native-pointer.mjs";

const phase = process.env.RUNE_EDITOR_PHASE;
const state = process.env.RUNE_WDIO_STATE_DIR;
const folder = join(state, "Book");
const source = join(folder, "chapter.md");
const read = (path) => existsSync(path) ? readFileSync(path, "utf8") : "";
const renamePart = async () => {
  await browser.execute(() => {
    const part = [...document.querySelectorAll(".ft-row")].find((row) => row.textContent.endsWith("Part"));
    if (!part) throw Error("Part folder missing");
    part.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 60, clientY: 100 }));
    const rename = [...document.querySelectorAll(".ctx-item")].find((item) => item.textContent.startsWith("Rename"));
    rename.click();
    document.querySelector(".prompt-input").value = "Appendix";
    document.querySelector(".prompt-card .btn-primary").click();
  });
  await $(".path-change-preview .btn-primary").waitForEnabled();
  const preview = await $(".path-change-preview").getText();
  expect(preview).toContain("chapter.md");
  expect(preview).toContain(".rune-project.json");
  await browser.execute(() => document.querySelector(".path-change-preview .btn-primary").click());
  await waitFor(() => read(source).includes("Appendix/other.MARKDOWN")
    && read(join(folder, ".rune-project.json")).includes("Appendix/other.MARKDOWN"), "Rename did not reconcile links and manifest");
  await waitFor(async () => (await active()).text.includes("Appendix/other.MARKDOWN"), "Open document not refreshed");
};

const history = (redo) => browser.execute((redo) => {
  const view = window.__RUNE_EDITOR_TEST__.view();
  view.focus();
  const mac = /Mac/i.test(navigator.platform);
  const key = redo && !mac ? "y" : "z";
  view.contentDOM.dispatchEvent(new KeyboardEvent("keydown", {
    key, code: "Key" + key.toUpperCase(), ctrlKey: !mac, metaKey: mac, shiftKey: mac && redo,
    bubbles: true, cancelable: true,
  }));
  return view.state.doc.toString();
}, redo);

const active = () => browser.execute(() => {
  const editor = window.__RUNE_EDITOR_TEST__;
  const view = editor.view();
  return {
    path: editor.path(), text: view.state.doc.toString(), head: view.state.selection.main.head,
    panes: document.querySelectorAll(".editor-pane-root").length,
    dirty: !!document.querySelector(".editor-pane-root.active .tab.active .dirty"),
    conflict: !!document.querySelector(".conflict-banner:not(.hidden)"),
  };
});
const waitFor = (predicate, message) => browser.waitUntil(predicate, { timeout: 15_000, interval: 80, timeoutMsg: message });

const drag = async (action) => {
  const real = action === "third" && process.env.RUNE_EDITOR_NATIVE_POINTER === "1";
  const points = await browser.execute(async (action, real) => {
    const from = document.querySelector(".editor-pane-root.active .tab.active .label");
    const target = action === "copy" ? document.querySelector(".editor-pane-root:not(.active)") : from.closest(".editor-pane-root");
    const r = from.getBoundingClientRect();
    const box = target.getBoundingClientRect();
    const start = { x: r.left + r.width / 2, y: r.top + r.height / 2 };
    const end = { x: box.left + box.width * (action === "copy" ? 0.5 : 0.13), y: box.top + box.height / 2 };
    if (real) {
      const gate = window.__RUNE_DOCKING_RELEASE_GATE__;
      await gate.focus();
      const metrics = await gate.metrics();
      return { start: gate.toPhysical(metrics, start), end: gate.toPhysical(metrics, end), scale: metrics.scaleFactor };
    }
    const fire = (type, point) => document.elementFromPoint(point.x, point.y).dispatchEvent(new MouseEvent(type, {
      bubbles: true, cancelable: true, clientX: point.x, clientY: point.y, button: 0,
      buttons: type === "mouseup" ? 0 : 1, ctrlKey: action === "copy" && type === "mouseup",
    }));
    fire("mousedown", start);
    fire("mousemove", end);
    if (document.querySelector(".drop-overlay").classList.contains("hidden")) throw Error("Drop target missing");
    if (action === "cancel") window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    fire("mouseup", end);
    return null;
  }, action, real);
  if (real) nativePointerDrag(points.start, points.end, points.scale);
};

function edit(text) {
  return browser.execute((text) => {
    const view = window.__RUNE_EDITOR_TEST__.view();
    view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: text }, selection: { anchor: 1, head: 4 } });
  }, text);
}

describe("Rune editor and real file recovery", () => {
  it("checks " + phase + " in an isolated Tauri process", async () => {
    await $('html[data-wdio-ready="true"]').waitForExist();
    if (phase === "restore") {
      await $('html[data-wdio-hot-exit-recovered="true"]').waitForExist();
      const restored = await active();
      expect(restored.path).toBeNull();
      expect(restored.text).toContain("Local draft");
      expect(restored.dirty).toBe(true);
      expect(read(source)).toBe("# External\r\n");
      return;
    }
    expect((await active()).text).toContain("Original");
    expect(await $(".error-banner .eb-msg").getText()).toContain("hot-exit-unrecognized-");
    await browser.execute(() => document.querySelector(".error-banner button").click());
    await renamePart();
    await drag("cancel");
    expect((await active()).panes).toBe(1);
    await edit("# Moved\n본문");
    await drag("move");
    await waitFor(async () => (await active()).panes === 2, "Single tab split disappeared");
    const moved = await active();
    expect(moved.text).toBe("# Moved\n본문");
    expect(moved.head).toBe(4);
    expect(await history(false)).toContain("Original");
    expect(await history(true)).toContain("Moved");
    await waitFor(() => read(source) === "# Moved\r\n본문", "Autosave did not retain CRLF");
    await drag("copy");
    await waitFor(async () => (await active()).text === "# Moved\n본문"
      && (await $$(".tab .label")).length === 2
      && await browser.execute(() => [...document.querySelectorAll(".tab .label")].every((el) => el.textContent === "chapter.md")),
    "Copy on modifier release failed");

    await browser.execute(() => window.__RUNE_EDITOR_TEST__.openProject());
    await $(".project-actions").waitForExist();
    await browser.execute(() => {
      const view = window.__RUNE_EDITOR_TEST__.view();
      view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: "# Unpublished edits\n원고" } });
      const publish = [...document.querySelectorAll(".project-actions button")].find((b) => b.textContent === "Publish");
      publish.click();
    });
    await waitFor(() => read(join(folder, "exports", "Example.html")).includes("Unpublished edits"), "Publication omitted the draft");
    await waitFor(() => read(source).includes("Unpublished edits"), "Draft did not autosave");

    await drag("third");
    await waitFor(async () => (await active()).panes === 3, "Could not move a tab into a third pane");
    expect((await active()).text).toContain("Unpublished edits");
    await edit("# Local draft");
    writeFileSync(source, "# External\r\n");
    await waitFor(async () => (await active()).conflict, "File watcher or compare-before-write did not detect conflict");
    await waitFor(() => read(join(state, "hot-exit.json")).includes("Local draft"), "Recovery did not reach disk");
    await browser.pause(950);
    expect(read(source)).toBe("# External\r\n");
    expect((await active()).text).toContain("Local draft");
  });
});
