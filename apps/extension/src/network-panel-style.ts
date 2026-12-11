export const networkPanelStyles = `
/* Hallmark · component: network panel · genre: modern-minimal · theme: petrol · v2.0.0 */
/* The request list and payload panes hold the focus, with teal reserved for selection. */
[data-theme="network"] {
  --panel: #101a1d;
  --surface: #172428;
  --raised: #203237;
  --ink: #f0f6f5;
  --muted: #aebfbe;
  --line: #3a5054;
  --accent: #a8f4db;
  --error: #ffb5a8;
  --shadow: #0006;
  --sans: "Inter", system-ui, sans-serif;
  --mono: "IBM Plex Mono", ui-monospace, monospace;
  color: var(--ink);
  color-scheme: dark;
  font: 13px/1.5 var(--sans);
}
:host {
  all: initial;
  position: fixed;
  inset: auto 16px 16px auto;
  z-index: 2147483647;
}
*, *::before, *::after { box-sizing: border-box; }
[hidden] { display: none !important; }
button {
  min-height: 32px;
  color: var(--ink);
  background: var(--surface);
  font: inherit;
  border: 1px solid var(--line);
  border-radius: 6px;
  padding: 4px 12px;
  cursor: pointer;
}
button:hover:not(:disabled) { background: var(--raised); }
button:active:not(:disabled) { transform: translateY(1px); }
button:focus-visible, [tabindex]:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: -2px;
}
button:disabled { opacity: .5; cursor: default; }
.launcher {
  display: block;
  margin-left: auto;
  min-width: 54px;
  min-height: 54px;
  border-radius: 50%;
  background: var(--panel);
  color: var(--accent);
  border-color: var(--accent);
  box-shadow: 0 5px 20px var(--shadow);
  font-weight: 650;
}
.panel {
  position: absolute;
  inset: auto 0 64px auto;
  width: min(720px, max(220px, calc(100dvi - 32px)));
  max-height: max(130px, calc(100dvb - 96px));
  background: var(--panel);
  border-radius: 12px;
  box-shadow: 0 16px 48px var(--shadow);
  display: flex;
  flex-direction: column;
  overflow: clip;
}
.heading, .detail-bar, .payload-heading {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 8px 12px;
}
.heading { padding: 8px 12px; border-bottom: 1px solid var(--line); }
h2, h3, p { margin: 0; overflow-wrap: anywhere; }
h2 { font-size: 15px; text-wrap: balance; }
h3 { font-size: 13px; }
.count { color: var(--muted); font-size: 12px; margin-left: auto; }
.close { padding-inline: 8px; }
.workspace {
  display: grid;
  grid-template-columns: minmax(150px, 31%) minmax(0, 1fr);
  min-height: 0;
  min-width: 0;
}
.requests {
  overflow: auto;
  max-height: 510px;
  background: var(--surface);
  border-right: 1px solid var(--line);
  padding: 4px;
}
.request {
  display: block;
  width: 100%;
  border: 0;
  border-radius: 4px;
  padding: 4px 8px;
  text-align: left;
  background: var(--surface);
}
.request[aria-current="true"] { background: var(--raised); box-shadow: inset 3px 0 var(--accent); }
.request-meta { display: flex; align-items: baseline; justify-content: space-between; gap: 8px; }
.request-url {
  display: block;
  font: 11px/1.6 var(--mono);
  overflow: clip;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.status { font: 11px var(--mono); color: var(--muted); }
.status[data-error="true"] { color: var(--error); }
.detail { overflow: auto; max-height: 510px; padding: 8px 12px 12px; }
.detail-bar { margin-bottom: 4px; }
.detail-url { font: 11px/1.65 var(--mono); color: var(--muted); overflow-wrap: anywhere; }
.payload { margin-top: 12px; border-top: 1px solid var(--line); padding-top: 8px; }
.payload button { font-size: 12px; }
.body {
  margin: 8px 0 0;
  padding: 8px 12px;
  border-radius: 5px;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  overflow: auto;
  max-height: 158px;
  background: var(--surface);
  font: 12px/1.55 var(--mono);
}
.muted, .message { color: var(--muted); }
.truncated { color: var(--error); font-size: 11px; margin-top: 4px; }
.message { padding: 16px; }
.feedback { color: var(--accent); font-size: 12px; }
.feedback[data-error="true"] { color: var(--error); }
@media (max-width: 520px) {
  .workspace { grid-template-columns: minmax(0, 1fr); grid-template-rows: minmax(42px, 115px) minmax(0, auto); }
  .requests { border-right: 0; border-bottom: 1px solid var(--line); }
}
`
