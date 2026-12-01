import VersoManual
import VersoBlueprint.PreviewManifest
import FvsDocs.Blueprint

open Verso Doc
open Verso.Genre Manual

private def siteCss : String := r##"
:root {
  --verso-content-max-width: 52rem;
  --verso-font-size: 16px;
  --verso-mobile-font-size: 15.5px;
  --verso-header-height: 3.25rem;
  --verso-toc-width: 17.5rem;
  --verso-toc-background-color: #f6f6f4;
  --verso-text-color: #161b26;
  --verso-text-font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "Helvetica Neue", Arial, sans-serif;
  --verso-structure-font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "Helvetica Neue", Arial, sans-serif;
  --verso-code-font-family: ui-monospace, "SF Mono", SFMono-Regular, Menlo, Monaco, Consolas, monospace;
  --fvs-bg: #fcfcfb;
  --fvs-surface: #f4f5f7;
  --fvs-surface-hover: #eaecef;
  --fvs-border: #dde1e7;
  --fvs-ink: #161b26;
  --fvs-ink-muted: #3d495e;
  --fvs-accent: #9a3412;
  --fvs-accent-tint: #fde8df;
  --fvs-link: #1e4280;
}

html {
  background: var(--fvs-bg);
  color: var(--fvs-ink);
  scrollbar-color: #c5cbd6 transparent;
  overflow-x: clip;
  max-width: 100%;
}

body {
  background: var(--fvs-bg);
  color: var(--fvs-ink);
  -webkit-font-smoothing: antialiased;
  overflow-x: clip;
  max-width: 100%;
}

::selection {
  background: var(--fvs-accent-tint);
  color: var(--fvs-ink);
}

:focus-visible {
  outline: 2px solid var(--fvs-accent);
  outline-offset: 2px;
  border-radius: 3px;
}

header {
  background: var(--fvs-bg);
  border-bottom: 1px solid var(--fvs-border);
  box-shadow: none;
  max-width: 100vw;
  box-sizing: border-box;
  overflow: hidden;
}

.header-title,
.header-title h1,
.toc-title,
.toc-title h1 {
  color: var(--fvs-ink);
  font-weight: 650;
  letter-spacing: -0.02em;
}

#toc {
  background: var(--verso-toc-background-color);
  border-right: 1px solid var(--fvs-border);
}

#toc a {
  color: var(--fvs-ink-muted);
  text-decoration: none;
}

#toc a:hover {
  color: var(--fvs-ink);
  text-decoration: underline;
  text-underline-offset: 0.18em;
}

#toc .current > a,
#toc .current,
#toc tr.current td a,
#toc .split-toc .current td:not(.num),
#toc .split-toc .title .current,
#toc .split-toc .title .current a {
  color: var(--fvs-accent);
  font-weight: 600;
  text-decoration: none;
  text-decoration-line: none;
  border-bottom: none;
}

main {
  background: var(--fvs-bg);
  min-width: 0;
  max-width: 100%;
}

.content-wrapper {
  max-width: var(--verso-content-max-width);
  width: 100%;
  box-sizing: border-box;
  min-width: 0;
  padding-top: 1.5rem;
  padding-bottom: 4rem;
}

.content-wrapper > section {
  min-width: 0;
  max-width: 100%;
}

main .titlepage h1,
.titlepage h1,
main h1 {
  color: var(--fvs-ink);
  font-size: clamp(1.75rem, 3vw, 2.35rem);
  line-height: 1.18;
  letter-spacing: -0.025em;
  text-wrap: balance;
  text-align: left;
  margin-top: 0.5rem;
  margin-bottom: 1rem;
}

main h2 {
  color: var(--fvs-ink);
  font-size: 1.38rem;
  line-height: 1.28;
  letter-spacing: -0.015em;
  text-wrap: balance;
  margin-top: 2.35rem;
  margin-bottom: 0.75rem;
  padding-bottom: 0.35rem;
  border-bottom: 1px solid var(--fvs-border);
}

main h3 {
  color: var(--fvs-ink);
  font-size: 1.08rem;
  line-height: 1.35;
  margin-top: 1.65rem;
  margin-bottom: 0.5rem;
}

main p,
main li,
main dd {
  color: var(--fvs-ink);
  line-height: 1.64;
  max-width: 72ch;
}

main li + li {
  margin-top: 0.4rem;
}

main dt {
  color: var(--fvs-ink);
  font-weight: 650;
  margin-top: 1.25rem;
  margin-bottom: 0.25rem;
}

main dd {
  margin-left: 0;
  padding-left: 1rem;
  border-left: 1px solid var(--fvs-border);
  margin-bottom: 0.9rem;
}

main a {
  color: var(--fvs-link);
  text-decoration: underline;
  text-decoration-thickness: 1px;
  text-underline-offset: 0.18em;
}

main a:hover {
  color: var(--fvs-accent);
}

/* Inline code */
main p code,
main li code,
main td code,
main dt code,
main dd code,
main h2 code,
main h3 code {
  background: var(--fvs-surface);
  color: var(--fvs-ink);
  border: 1px solid var(--fvs-border);
  border-radius: 4px;
  padding: 0.08em 0.34em;
  font-size: 0.875em;
}

/* Code blocks with copy button */
.fvs-code-wrap {
  position: relative;
  margin: 1.15rem 0 1.4rem;
}

main pre {
  background: var(--fvs-surface);
  color: var(--fvs-ink);
  border: 1px solid var(--fvs-border);
  border-radius: 6px;
  padding: 1rem 1.15rem;
  margin: 1.15rem 0 1.4rem;
  font-size: 0.855rem;
  line-height: 1.55;
  overflow-x: auto;
  max-width: 100%;
}

.fvs-code-wrap pre {
  margin: 0;
  padding: 2.25rem 1.15rem 1rem;
}

main pre code {
  background: transparent;
  border: none;
  padding: 0;
  font-size: inherit;
}

.fvs-copy-btn {
  position: absolute;
  top: 0.55rem;
  right: 0.55rem;
  background: #ffffff;
  color: var(--fvs-ink-muted);
  border: 1px solid var(--fvs-border);
  border-radius: 4px;
  padding: 0.22rem 0.58rem;
  font-family: var(--verso-text-font-family);
  font-size: 0.76rem;
  font-weight: 600;
  line-height: 1.3;
  cursor: pointer;
  transition: background-color 120ms ease, color 120ms ease, border-color 120ms ease;
}

.fvs-copy-btn:hover {
  background: var(--fvs-surface-hover);
  color: var(--fvs-ink);
  border-color: #b8c0cc;
}

.fvs-copy-btn[data-copied="true"] {
  background: var(--fvs-accent-tint);
  color: var(--fvs-accent);
  border-color: var(--fvs-accent);
}

/* Tables */
table.tabular {
  width: 100%;
  border-collapse: collapse;
  border-spacing: 0;
  margin: 1.35rem 0 1.6rem;
  font-size: 0.935rem;
  background: #ffffff;
  border: 1px solid var(--fvs-border);
  border-radius: 6px;
  overflow: hidden;
}

table.tabular th {
  background: var(--fvs-surface);
  color: var(--fvs-ink);
  font-weight: 650;
  padding: 0.65rem 0.85rem;
  border-bottom: 1px solid var(--fvs-border);
  text-align: left;
}

table.tabular td {
  padding: 0.65rem 0.85rem;
  border-bottom: 1px solid #ebedf1;
  color: var(--fvs-ink);
  line-height: 1.5;
  vertical-align: top;
}

table.tabular tr:last-child td {
  border-bottom: none;
}

table.tabular td:first-child code {
  white-space: nowrap;
}

/* Embedded SVG figures */
main p:has(> img[src$=".svg"]) {
  max-width: 100%;
  margin: 1.5rem 0 1.75rem;
  overflow-x: auto;
}

main img[src$=".svg"] {
  display: block;
  width: 100%;
  height: auto;
  max-width: 100%;
  border-radius: 6px;
}

/* Section ToC on landing page */
ol.section-toc {
  padding-left: 1.25rem;
  margin-top: 0.75rem;
}

ol.section-toc li {
  margin: 0.45rem 0;
  font-size: 1.02rem;
}

/* Prev / Next buttons */
nav.prev-next-buttons {
  margin: 1.5rem 0;
  display: flex;
  flex-wrap: wrap;
  justify-content: space-between;
  gap: 0.5rem;
  max-width: 100%;
}

nav.prev-next-buttons a.local-button.active {
  border: 1px solid var(--fvs-border);
  border-radius: 5px;
  background: #ffffff;
  color: var(--fvs-ink);
  text-decoration: none;
  max-width: 100%;
  box-sizing: border-box;
  white-space: normal;
  height: auto;
}

nav.prev-next-buttons a.local-button.active:hover {
  border-color: var(--fvs-accent);
  color: var(--fvs-accent);
}

/* Build metadata bar */
.bp_build_metadata {
  justify-content: flex-start;
  margin-bottom: 1.4rem;
  color: var(--fvs-ink-muted);
  font-family: var(--verso-text-font-family);
}

@media (max-width: 720px) {
  :root {
    --search-bar-width: 7.5rem;
  }

  .header-title-wrapper {
    min-width: 0;
    overflow: hidden;
  }

  .header-title h1 {
    font-size: 1.1rem;
    white-space: nowrap;
  }

  #search-wrapper .combobox .cb_edit {
    width: var(--search-bar-width);
  }

  .with-toc {
    display: block;
    max-width: 100vw;
  }

  .with-toc > main {
    padding-left: 0;
    max-width: 100vw;
    width: 100%;
    box-sizing: border-box;
  }

  .content-wrapper {
    max-width: 100vw;
    width: 100%;
    padding-left: 1rem;
    padding-right: 1rem;
    box-sizing: border-box;
  }

  nav.prev-next-buttons {
    flex-direction: column;
  }

  nav.prev-next-buttons a.local-button.active {
    width: 100%;
  }

  table.tabular {
    display: block;
    max-width: 100%;
    overflow-x: auto;
    -webkit-overflow-scrolling: touch;
  }
}
"##

private def copyButtonJs : String := r##"
document.addEventListener("DOMContentLoaded", function () {
  var pres = document.querySelectorAll("main pre");
  pres.forEach(function (pre) {
    if (pre.parentElement && pre.parentElement.classList.contains("fvs-code-wrap")) return;
    var wrap = document.createElement("div");
    wrap.className = "fvs-code-wrap";
    pre.parentNode.insertBefore(wrap, pre);
    wrap.appendChild(pre);

    var btn = document.createElement("button");
    btn.type = "button";
    btn.className = "fvs-copy-btn";
    btn.setAttribute("aria-label", "Copy code block");
    btn.textContent = "Copy";

    btn.addEventListener("click", function () {
      var codeEl = pre.querySelector("code");
      var text = (codeEl ? codeEl.textContent : pre.textContent) || "";
      var done = function () {
        btn.textContent = "Copied";
        btn.setAttribute("data-copied", "true");
        window.setTimeout(function () {
          btn.textContent = "Copy";
          btn.removeAttribute("data-copied");
        }, 1600);
      };
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(text).then(done, function () {});
      } else {
        var ta = document.createElement("textarea");
        ta.value = text;
        ta.style.position = "fixed";
        ta.style.opacity = "0";
        document.body.appendChild(ta);
        ta.select();
        try {
          document.execCommand("copy");
          done();
        } catch (_e) {}
        document.body.removeChild(ta);
      }
    });
    wrap.appendChild(btn);
  });
});
"##

private def siteConfig : RenderConfig :=
  let base : RenderConfig := {}
  let htmlCfg := base.toHtmlConfig
  let assets := htmlCfg.toHtmlAssets.combine {
    extraCss := [siteCss]
    extraJs := [copyButtonJs]
  }
  { base with
    toHtmlConfig := {
      htmlCfg with
      toHtmlAssets := assets
      extraFilesHtml := [("../assets", "assets")]
      extraHead := #[
        Lean.Html.element "link" #[
          ("rel", "icon"),
          ("href", "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 32 32'%3E%3Crect width='32' height='32' rx='6' fill='%23161b26'/%3E%3Ctext x='16' y='22' text-anchor='middle' fill='%23fcfcfb' font-family='sans-serif' font-size='16' font-weight='700'%3EF%3C/text%3E%3C/svg%3E")
        ] .empty
      ]
      sourceLink := some "https://github.com/Beneficial-AI-Foundation/formal-verification-skills"
      issueLink := some "https://github.com/Beneficial-AI-Foundation/formal-verification-skills/issues"
      htmlDepth := 1
    }
  }

private def outputDirFromArgs (args : List String) : System.FilePath :=
  let rec go : List String → System.FilePath
    | "--output" :: dir :: _ => dir
    | _ :: rest => go rest
    | [] => "_out"
  go args

private def ensureChapterRootAnchors (outDir : System.FilePath) : IO Unit := do
  for slug in ["quick-start", "auto-track", "starter-kit", "fc-track", "crypto-track", "all-tracks"] do
    let file := outDir / "html-multi" / slug / "index.html"
    if ← file.pathExists then
      let html ← IO.FS.readFile file
      let anchor := s!"<h1 id=\"{slug}\">"
      if (html.splitOn anchor).length == 1 then
        let updated := html.replace "<section>\n            <h1>" s!"<section>\n            {anchor}"
        IO.FS.writeFile file updated

def main (args : List String) : IO UInt32 := do
  let code ← Informal.PreviewManifest.blueprintMainWithPreviewData
    (%doc FvsDocs.Blueprint)
    args
    (extensionImpls := by exact extension_impls%)
    (config := siteConfig)
  if code == 0 then
    ensureChapterRootAnchors (outputDirFromArgs args)
  return code
