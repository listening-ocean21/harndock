import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vite-plus/test";

import { SidebarBrandMark } from "./SidebarChrome";

describe("SidebarChrome brand", () => {
  it("renders the Harndock wordmark", () => {
    const html = renderToStaticMarkup(<SidebarBrandMark onBackdrop={false} />);

    expect(html).toContain('data-sidebar-brand="harndock"');
    expect(html).toContain(">Harndock<");
    expect(html).not.toContain("Vector");
    expect(html).not.toContain("Comet");
    expect(html).not.toContain('aria-label="T3"');
  });

  it("uses the backdrop text color over media", () => {
    const html = renderToStaticMarkup(<SidebarBrandMark onBackdrop />);

    expect(html).toContain("text-white");
  });
});
