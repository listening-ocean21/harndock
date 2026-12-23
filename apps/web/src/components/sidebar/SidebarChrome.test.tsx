import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vite-plus/test";

import { SidebarBrandMark, resolveSidebarBrand } from "./SidebarChrome";

describe("SidebarChrome brand", () => {
  it("uses Vela only for the Electron development build", () => {
    expect(resolveSidebarBrand(true, "Dev")).toBe("vela");
    expect(resolveSidebarBrand(false, "Dev")).toBe("t3-code");
    expect(resolveSidebarBrand(true, "Beta")).toBe("t3-code");

    const html = renderToStaticMarkup(<SidebarBrandMark brand="vela" onBackdrop={false} />);

    expect(html).toContain('data-sidebar-brand="vela"');
    expect(html).toContain(">Vela<");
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
