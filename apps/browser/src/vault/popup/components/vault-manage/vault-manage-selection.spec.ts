import { VaultManageSelection } from "./vault-manage-selection";

describe("VaultManageSelection", () => {
  const visible = ["a", "b", "c", "d", "e"];
  let selection: VaultManageSelection;

  const selected = () => [...selection.ids()].sort();

  beforeEach(() => {
    selection = new VaultManageSelection();
  });

  it("toggles single rows on and off", () => {
    selection.toggle("b", false, visible);
    selection.toggle("d", false, visible);
    expect(selected()).toEqual(["b", "d"]);
    expect(selection.count()).toBe(2);

    selection.toggle("b", false, visible);
    expect(selected()).toEqual(["d"]);
    expect(selection.has("b")).toBe(false);
  });

  it("shift-click selects the range from the anchor in visible order", () => {
    selection.toggle("b", false, visible);
    selection.toggle("e", true, visible);
    expect(selected()).toEqual(["b", "c", "d", "e"]);
  });

  it("shift-click works upwards too", () => {
    selection.toggle("d", false, visible);
    selection.toggle("a", true, visible);
    expect(selected()).toEqual(["a", "b", "c", "d"]);
  });

  it("shift-click on a selected row deselects the range", () => {
    selection.setAll(visible, true);
    selection.toggle("b", false, visible); // b off, anchor b
    selection.toggle("d", true, visible); // d is on, so the range turns off
    expect(selected()).toEqual(["a", "e"]);
  });

  it("shift-click without an anchor toggles just the row", () => {
    selection.toggle("c", true, visible);
    expect(selected()).toEqual(["c"]);
  });

  it("selects and deselects all visible rows, keeping others", () => {
    selection.toggle("z", false, ["z"]);
    selection.setAll(visible, true);
    expect(selection.count()).toBe(6);

    selection.setAll(visible, false);
    expect(selected()).toEqual(["z"]);
  });

  it("reports the header state for the visible rows", () => {
    expect(selection.stateOf(visible)).toBe("none");
    selection.toggle("a", false, visible);
    expect(selection.stateOf(visible)).toBe("some");
    selection.setAll(visible, true);
    expect(selection.stateOf(visible)).toBe("all");
    expect(selection.stateOf([])).toBe("none");
  });

  it("prunes ids that are no longer present and forgets a pruned anchor", () => {
    selection.toggle("b", false, visible);
    selection.toggle("c", false, visible);
    const before = selection.ids();

    selection.prune(["a", "c", "d"]);
    expect(selected()).toEqual(["c"]);
    expect(selection.ids()).not.toBe(before);

    // anchor "c" survived; a shift-click ranges from it
    selection.toggle("d", true, ["a", "c", "d"]);
    expect(selected()).toEqual(["c", "d"]);

    selection.prune(["a"]);
    selection.toggle("a", true, ["a"]);
    expect(selected()).toEqual(["a"]);
  });

  it("does not emit a new set when pruning changes nothing", () => {
    selection.toggle("a", false, visible);
    const before = selection.ids();
    selection.prune(visible);
    expect(selection.ids()).toBe(before);
  });

  it("restores a snapshot, anchor included", () => {
    selection.toggle("b", false, visible);
    selection.toggle("c", false, visible);
    const snap = selection.snapshot();

    const other = new VaultManageSelection();
    other.restore(snap.ids, snap.anchor);
    other.toggle("e", true, visible);

    expect([...other.ids()].sort()).toEqual(["b", "c", "d", "e"]);
  });

  it("clears everything", () => {
    selection.setAll(visible, true);
    selection.clear();
    expect(selection.count()).toBe(0);
  });
});
