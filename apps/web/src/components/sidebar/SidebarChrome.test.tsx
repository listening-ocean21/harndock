import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vite-plus/test";

import { SidebarBrandMark, resolveSidebarBrand } from "./SidebarChrome";

describe("SidebarChrome brand", () => {
  it("uses Harndock for the Electron development build and Harndock baseName", () => {
    expect(resolveSidebarBrand(true, "Dev")).toBe("harndock");
    expect(resolveSidebarBrand(true, "Beta", "Harndock")).toBe("harndock");
    expect(resolveSidebarBrand(false, "Dev")).toBe("t3-code");
    expect(resolveSidebarBrand(true, "Beta")).toBe("t3-code");

    const html = renderToStaticMarkup(<SidebarBrandMark brand="harndock" onBackdrop={false} />);

    expect(html).toContain('data-sidebar-brand="harndock"');
    expect(html).toContain(">Harndock<");
    expect(html).not.toContain("Vector");
    expect(html).not.toContain("Comet");
    expect(html).not.toContain('aria-label="T3"');
  });

  it("keeps T3 Code for other builds", () => {
    const html = renderToStaticMarkup(<SidebarBrandMark brand="t3-code" onBackdrop={false} />);

    expect(html).toContain('data-sidebar-brand="t3-code"');
    expect(html).toContain('aria-label="T3"');
    expect(html).toContain("Code");
  });
});
