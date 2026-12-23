import { describe, expect, it } from "vitest";
import { authorizeParamsFrom, clientGuides, isSafeRedirect, staysOnPage } from "@/web/lib/connect";

describe("the consent page's own checks", () => {
  it("passes on only the OAuth parameters from the address bar", () => {
    const search = new URLSearchParams(
      "response_type=code&client_id=twc_1&redirect_uri=https%3A%2F%2Fa.example%2Fcb&state=s&code_challenge=c&code_challenge_method=S256&utm_source=x&approve=true",
    );
    expect(authorizeParamsFrom(search)).toEqual({
      response_type: "code",
      client_id: "twc_1",
      redirect_uri: "https://a.example/cb",
      state: "s",
      code_challenge: "c",
      code_challenge_method: "S256",
    });
  });

  it("will not navigate to anything a browser would run or open locally", () => {
    for (const target of [
      "javascript:alert(1)",
      "JaVaScRiPt:alert(1)",
      "data:text/html,x",
      "file:///etc/passwd",
      "",
      "/relative",
    ]) {
      expect(isSafeRedirect(target), target).toBe(false);
    }
    for (const target of [
      "https://claude.ai/cb?code=1",
      "http://localhost:4000/cb",
      "cursor://anysphere.cursor-mcp/cb?code=1",
    ]) {
      expect(isSafeRedirect(target), target).toBe(true);
    }
  });

  it("knows when handing over to an app leaves this tab open", () => {
    expect(staysOnPage("cursor://anysphere.cursor-mcp/cb")).toBe(true);
    expect(staysOnPage("https://claude.ai/cb")).toBe(false);
  });
});

describe("the connect guides", () => {
  it("put this site's own /mcp address into every snippet that has one", () => {
    const guides = clientGuides("https://twiggy.example/mcp");
    expect(guides.map((g) => g.id)).toEqual(["claude", "chatgpt", "claude-code", "cursor", "vscode", "inspector"]);
    expect(guides.find((g) => g.id === "claude-code")!.snippet!.text).toBe(
      "claude mcp add --transport http twiggy https://twiggy.example/mcp",
    );
    expect(JSON.parse(guides.find((g) => g.id === "cursor")!.snippet!.text)).toEqual({
      mcpServers: { twiggy: { url: "https://twiggy.example/mcp" } },
    });
    // No snippet ever contains a token: that is the point of OAuth.
    expect(JSON.stringify(guides)).not.toMatch(/Bearer|twg_/);
  });
});
