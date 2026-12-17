import { describe, it, expect, vi } from "vitest";
import { emptyTabs, openOrFocus, newUntitled, activeTab, updateActiveText, markActiveSaved, closeTab, tabDirty } from "./tabs";

describe("tabs model", () => {
  it("only serializes a draft for a length tie and keeps undo dirty during a different write", () => {
    const base = openOrFocus(emptyTabs(), "/a.md", "one");
    const toString = vi.fn(() => "edit");
    const changed = updateActiveText(base, { length: 4, toString });
    expect(tabDirty(activeTab(changed)!)).toBe(true);
    expect(toString).not.toHaveBeenCalled();
    const equalLength = updateActiveText(base, { length: 3, toString: () => "two" });
    expect(tabDirty(activeTab(equalLength)!)).toBe(true);
    expect(tabDirty({ ...activeTab(base)!, pendingText: "two" })).toBe(true);
    expect(tabDirty({ ...activeTab(base)!, pendingText: "one" })).toBe(false);
  });
  it("openOrFocus adds and activates a tab", () => {
    const s = openOrFocus(emptyTabs(), "/a.md", "A");
    expect(s.tabs.length).toBe(1);
    expect(activeTab(s)!.path).toBe("/a.md");
    expect(tabDirty(activeTab(s)!)).toBe(false);
  });
  it("opening the same path focuses the existing tab (no duplicate)", () => {
    let s = openOrFocus(emptyTabs(), "/a.md", "A");
    s = openOrFocus(s, "/b.md", "B");
    s = openOrFocus(s, "/a.md", "A");
    expect(s.tabs.length).toBe(2);
    expect(activeTab(s)!.path).toBe("/a.md");
  });
  it("updateActiveText makes the active tab dirty; markActiveSaved clears it", () => {
    let s = openOrFocus(emptyTabs(), "/a.md", "A");
    s = updateActiveText(s, "A edited");
    expect(tabDirty(activeTab(s)!)).toBe(true);
    s = markActiveSaved(s, "/a.md", "A edited");
    expect(tabDirty(activeTab(s)!)).toBe(false);
  });
  it("newUntitled adds an empty active tab with null path", () => {
    const s = newUntitled(emptyTabs());
    expect(activeTab(s)!.path).toBeNull();
  });
  it("closeTab removes and activates a neighbor; closing last leaves null", () => {
    let s = openOrFocus(emptyTabs(), "/a.md", "A");
    s = openOrFocus(s, "/b.md", "B");
    const aId = s.tabs[0].id;
    s = closeTab(s, s.activeId!);
    expect(s.tabs.length).toBe(1);
    expect(s.activeId).toBe(aId);
    s = closeTab(s, aId);
    expect(s.tabs.length).toBe(0);
    expect(s.activeId).toBeNull();
  });
});
