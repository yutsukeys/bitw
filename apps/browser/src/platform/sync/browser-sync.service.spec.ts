import { setImmediate } from "node:timers/promises";

// eslint-disable-next-line no-restricted-imports -- Exercise the browser wrapper around the shared sync service.
import { DefaultSyncService } from "@bitwarden/common/platform/sync/internal";

import { BrowserSyncService } from "./browser-sync.service";

describe("BrowserSyncService", () => {
  beforeEach(() => {
    Object.defineProperty(navigator, "locks", {
      configurable: true,
      value: jest.requireActual("node:worker_threads").locks,
    });
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it("checks for a newer revision only after the previous sync has finished processing", async () => {
    const sync: BrowserSyncService = Object.create(BrowserSyncService.prototype);
    const events: string[] = [];
    let popup: Promise<boolean>;
    jest
      .spyOn(DefaultSyncService.prototype, "fullSync")
      .mockImplementationOnce(() => {
        events.push("downloaded");
        popup = sync.fullSync(false);
        // Node's lock manager holds the lock only for native promises, so use a Node timer.
        return setImmediate().then(() => {
          events.push("processed");
          return true;
        });
      })
      .mockImplementationOnce(async () => {
        events.push("checked");
        return true;
      });

    await sync.fullSync(true);
    await popup!;
    expect(events).toEqual(["downloaded", "processed", "checked"]);
  });
});
