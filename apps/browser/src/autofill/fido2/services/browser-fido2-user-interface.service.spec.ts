import { mock } from "jest-mock-extended";

import { AuthService } from "@bitwarden/common/auth/abstractions/auth.service";
import { AuthenticationStatus } from "@bitwarden/common/auth/enums/authentication-status";

import {
  BrowserFido2ParentWindowReference,
  BrowserFido2UserInterfaceService,
  FIDO2_IN_PAGE_DECLINED,
  Fido2InPageUserInterface,
  SessionClosedError,
} from "./browser-fido2-user-interface.service";

describe("BrowserFido2UserInterfaceService, asking on the page before the popout", () => {
  const tab = { id: 7, url: "https://example.com/" } as BrowserFido2ParentWindowReference;
  const newCredential = {
    credentialName: "Example",
    userName: "me",
    userHandle: "handle",
    userVerification: true,
    rpId: "example.com",
  };
  let authService: ReturnType<typeof mock<AuthService>>;
  let inPage: jest.Mocked<Fido2InPageUserInterface>;
  let service: BrowserFido2UserInterfaceService;

  const session = async (abortController = new AbortController(), fallbackSupported = false) => {
    const created = await service.newSession(fallbackSupported, tab, abortController);
    // The popout is not what these tests are about: reaching for it is the observable outcome.
    jest.spyOn(created as any, "connect").mockRejectedValue(new Error("popout"));
    return created;
  };

  beforeEach(() => {
    authService = mock<AuthService>();
    authService.getAuthStatus.mockResolvedValue(AuthenticationStatus.Unlocked);
    inPage = {
      unlock: jest.fn(),
      confirmNewCredential: jest.fn(),
      informExcludedCredential: jest.fn(),
      informCredentialNotFound: jest.fn(),
    };
    service = new BrowserFido2UserInterfaceService(authService);
    service.inPage = inPage;
  });

  describe("saving a new passkey", () => {
    it("takes the answer the user gave on the page", async () => {
      inPage.confirmNewCredential.mockResolvedValue({ cipherId: "cipher-1", userVerified: true });
      const abortController = new AbortController();

      const answer = await (await session(abortController)).confirmNewCredential(newCredential);

      expect(answer).toEqual({ cipherId: "cipher-1", userVerified: true });
      expect(inPage.confirmNewCredential).toHaveBeenCalledWith(tab, newCredential, abortController);
    });

    it("ends the request when the user left the question on the page", async () => {
      inPage.confirmNewCredential.mockResolvedValue(FIDO2_IN_PAGE_DECLINED);
      const abortController = new AbortController();

      await expect(
        (await session(abortController)).confirmNewCredential(newCredential),
      ).rejects.toBeInstanceOf(SessionClosedError);
      expect(abortController.signal.aborted).toBe(true);
    });

    it("uses the popout when the page cannot ask", async () => {
      inPage.confirmNewCredential.mockResolvedValue(undefined);

      await expect((await session()).confirmNewCredential(newCredential)).rejects.toThrow("popout");
    });

    it("uses the popout when asking on the page fails", async () => {
      inPage.confirmNewCredential.mockRejectedValue(new Error("no page"));

      await expect((await session()).confirmNewCredential(newCredential)).rejects.toThrow("popout");
    });

    it("uses the popout when there is no way to ask on the page", async () => {
      service.inPage = undefined;

      await expect((await session()).confirmNewCredential(newCredential)).rejects.toThrow("popout");
    });
  });

  describe("the passkey the site wants to create already exists", () => {
    it("tells the user on the page and hands over to the browser when they ask for that", async () => {
      inPage.informExcludedCredential.mockResolvedValue("useDevice");
      const abortController = new AbortController();

      await (await session(abortController, true)).informExcludedCredential(["cipher-1"]);

      expect(inPage.informExcludedCredential).toHaveBeenCalledWith(
        tab,
        ["cipher-1"],
        true,
        abortController,
      );
      expect(abortController.signal.aborted).toBe(true);
      expect(abortController.signal.reason).toBe("UserRequestedFallback");
    });

    it("leaves the request to end as it does when the user closes the notice", async () => {
      inPage.informExcludedCredential.mockResolvedValue("closed");
      const abortController = new AbortController();

      await (await session(abortController)).informExcludedCredential(["cipher-1"]);

      expect(abortController.signal.aborted).toBe(false);
    });

    it("uses the popout when the page cannot show the notice", async () => {
      inPage.informExcludedCredential.mockResolvedValue(undefined);

      await expect((await session()).informExcludedCredential(["cipher-1"])).rejects.toThrow(
        "popout",
      );
    });
  });

  describe("the vault has no passkey for the site's sign-in", () => {
    it("steps aside for the browser's own passkeys without asking the user first", async () => {
      const abortController = new AbortController();

      await (await session(abortController, true)).informCredentialNotFound();

      expect(abortController.signal.reason).toBe("UserRequestedFallback");
      expect(inPage.informCredentialNotFound).not.toHaveBeenCalled();
    });

    it("tells the user on the page when the browser cannot take over", async () => {
      inPage.informCredentialNotFound.mockResolvedValue("closed");
      const abortController = new AbortController();

      await (await session(abortController, false)).informCredentialNotFound();

      expect(inPage.informCredentialNotFound).toHaveBeenCalledWith(tab, abortController);
      expect(abortController.signal.aborted).toBe(false);
    });

    it("uses the popout when the page cannot show the notice either", async () => {
      inPage.informCredentialNotFound.mockResolvedValue(undefined);

      await expect((await session()).informCredentialNotFound()).rejects.toThrow("popout");
    });
  });

  describe("a locked vault", () => {
    beforeEach(() => {
      authService.getAuthStatus.mockResolvedValue(AuthenticationStatus.Locked);
    });

    it("goes on once the user has unlocked on the page", async () => {
      inPage.unlock.mockResolvedValue(true);

      await expect((await session()).ensureUnlockedVault()).resolves.toBeUndefined();
    });

    it("ends the request when the user left the unlock prompt", async () => {
      inPage.unlock.mockResolvedValue(FIDO2_IN_PAGE_DECLINED);
      const abortController = new AbortController();

      await expect((await session(abortController)).ensureUnlockedVault()).rejects.toBeInstanceOf(
        SessionClosedError,
      );
      expect(abortController.signal.aborted).toBe(true);
    });

    it("uses the popout when the page cannot show the prompt", async () => {
      inPage.unlock.mockResolvedValue(false);

      await expect((await session()).ensureUnlockedVault()).rejects.toThrow("popout");
    });

    it("asks nothing when the vault is unlocked", async () => {
      authService.getAuthStatus.mockResolvedValue(AuthenticationStatus.Unlocked);

      await (await session()).ensureUnlockedVault();

      expect(inPage.unlock).not.toHaveBeenCalled();
    });
  });
});
