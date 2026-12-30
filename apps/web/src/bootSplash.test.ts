import { describe, expect, it } from "vite-plus/test";

import indexHtml from "../index.html?raw";

const inlineScripts = [...indexHtml.matchAll(/<script>([\s\S]*?)<\/script>/g)].map(
  (match) => match[1] ?? "",
);
const brandingScript = inlineScripts.find((script) => script.includes("getAppBranding")) ?? "";
const logoScript = inlineScripts.find((script) => script.includes("/vector-comet-dev.png")) ?? "";

if (!brandingScript || !logoScript) {
  throw new Error("Could not find the desktop boot splash scripts in index.html");
}

function runBrandingScript(stageLabel: string, displayName: string) {
  const documentElement = { dataset: {} as Record<string, string | undefined> };
  const fakeDocument = { title: "Harndock", documentElement };
  const fakeWindow = {
    desktopBridge: { getAppBranding: () => ({ displayName, stageLabel }) },
  };

  new Function("window", "document", brandingScript)(fakeWindow, fakeDocument);

  return {
    title: fakeDocument.title,
    appStage: documentElement.dataset.appStage,
    appDisplayName: documentElement.dataset.appDisplayName,
  };
}

function runLogoScript(appStage: string, displayName?: string) {
  const logo = { src: "/vector-comet-dev.png", alt: "Harndock" };
  const card = {
    attributes: {} as Record<string, string>,
    setAttribute(name: string, value: string) {
      this.attributes[name] = value;
    },
  };
  const hint = {
    textContent:
      "This step can take a while with a lot of chat history. Harndock opens when it's done.",
  };
  const fakeDocument = {
    documentElement: {
      dataset: { appStage, ...(displayName ? { appDisplayName: displayName } : {}) },
    },
    getElementById: (id: string) => {
      if (id === "boot-shell-logo") return logo;
      if (id === "boot-shell-card") return card;
      if (id === "boot-shell-progress-hint") return hint;
      return null;
    },
  };

  new Function("document", logoScript)(fakeDocument);

  return { logo, cardAriaLabel: card.attributes["aria-label"], hint: hint.textContent };
}

describe("desktop boot splash branding", () => {
  it("marks the dev stage and packaged Harndock with the Harndock splash", () => {
    expect(runBrandingScript("Dev", "Harndock (Dev)")).toEqual({
      title: "Harndock (Dev)",
      appStage: "dev",
      appDisplayName: "Harndock (Dev)",
    });
    expect(runLogoScript("dev", "Harndock (Dev)")).toEqual({
      logo: { src: "/vector-comet-dev.png", alt: "Harndock (Dev)" },
      cardAriaLabel: "Harndock (Dev) splash screen",
      hint: "This step can take a while with a lot of chat history. Harndock opens when it's done.",
    });
  });

  it("uses the Harndock splash for packaged Beta builds and strips the stage from the hint", () => {
    expect(runBrandingScript("Beta", "Harndock (Beta)")).toEqual({
      title: "Harndock (Beta)",
      appStage: "beta",
      appDisplayName: "Harndock (Beta)",
    });
    expect(runLogoScript("beta", "Harndock (Beta)")).toEqual({
      logo: { src: "/vector-comet-dev.png", alt: "Harndock (Beta)" },
      cardAriaLabel: "Harndock (Beta) splash screen",
      hint: "This step can take a while with a lot of chat history. Harndock opens when it's done.",
    });
  });

  it("falls back to Harndock when no desktop branding is injected", () => {
    expect(runLogoScript("beta")).toEqual({
      logo: { src: "/vector-comet-dev.png", alt: "Harndock" },
      cardAriaLabel: "Harndock splash screen",
      hint: "This step can take a while with a lot of chat history. Harndock opens when it's done.",
    });
  });
});
