import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vite-plus/test";

import { SidebarStageBackdrop, StageBackdropButtonArt } from "./SidebarStageBackdrop";

describe("SidebarStageBackdrop", () => {
  it("renders Vector Comet artwork for the dev stage", () => {
    const html = renderToStaticMarkup(<SidebarStageBackdrop variant="dev" />);

    expect(html).toContain('data-stage-art="vector-comet"');
    expect(html).toContain('viewBox="0 0 480 96"');
    expect(html).not.toContain("blueprint");
    expect(html).not.toContain("<pattern");
  });

  it("keeps the nightly sky artwork for nightly", () => {
    const html = renderToStaticMarkup(<SidebarStageBackdrop variant="nightly" />);

    expect(html).toContain('data-stage-art="nightly"');
    expect(html).not.toContain('data-stage-art="vector-comet"');
  });

  it("uses a focused Vector Comet crop for the send button", () => {
    const html = renderToStaticMarkup(<StageBackdropButtonArt variant="dev" />);

    expect(html).toContain('data-stage-art="vector-comet"');
    expect(html).toContain('viewBox="330 0 64 64"');
  });
});
