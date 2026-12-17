import { describe, expect, it, vi } from "vitest";
import { createReferenceIndex } from "./referenceIndex";

const files = Array.from({ length: 20 }, (_, i) => ({ path: `${i}.md`, absolutePath: `/w/${i}.md` }));

describe("reference index", () => {
  it("shares concurrent reads, uses all drafts and invalidates only affected documents", async () => {
    const read = vi.fn(async () => ({ status: "ok" as const, data: "[@disk]" }));
    const index = createReferenceIndex(read);
    const drafts = new Map([["/w/0.md", "[@active]"], ["/w/1.md", ""]]);
    const results = await Promise.all(Array.from({ length: 5 }, () => index.load(files, drafts)));
    expect(read).toHaveBeenCalledTimes(18);
    expect(results[0][0].groups[0].items[0].key).toBe("active");
    expect(results[0][1].groups).toEqual([]);
    read.mockResolvedValue({ status: "ok", data: "[@changed]" });
    drafts.set("/w/0.md", "[@edited]");
    index.invalidate(["/w/3.md"]);
    const changed = await index.load(files, drafts);
    expect(read).toHaveBeenCalledTimes(19);
    expect(changed[0].groups[0].items[0].key).toBe("edited");
    expect(changed[2].groups[0].items[0].key).toBe("disk");
    expect(changed[3].groups[0].items[0].key).toBe("changed");
    index.invalidate(["/w"]);
    await index.load(files, drafts);
    expect(read).toHaveBeenCalledTimes(37);
  });

  it("retries failed reads and never folds case on POSIX", async () => {
    const read = vi.fn(async () => ({ status: "ok" as const, data: "[@a]" }));
    read.mockRejectedValueOnce(new Error("denied"));
    const index = createReferenceIndex(read);
    const documents = [{ path: "A.md", absolutePath: "/w/A.md" }, { path: "a.md", absolutePath: "/w/a.md" }];
    await expect(index.load(documents, new Map())).rejects.toThrow("denied");
    await index.load(documents, new Map());
    expect(read).toHaveBeenCalledTimes(3);
    await expect(index.load(documents, new Map([["/w/a.md", null]]))).rejects.toThrow("Conflicting");
  });
});
