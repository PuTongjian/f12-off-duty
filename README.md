# F12 Off Duty

*Your F12 key just filed for PTO.*

A tiny Chrome extension for debugging localhost right on the page.

- Inspect the last 50 Fetch/XHR requests in a floating panel.
- Manage URL matching and ignore rules under **规则设置** (Rules). By default, the panel ignores requests whose path is `/favicon.ico`.
- Copy the request body, the response's `data` field, or both as JSON. If there's no `data` field, copy the full response body.
- Right-click and choose **复制当前页面源码路径** to copy the current Vue route's source file path.

## Get started

1. Install Bun 1.4.2 or later, then run `bun install` and `bun run build` from the repository root.
2. Open `chrome://extensions` in Chrome 116+ and enable **Developer mode**.
3. Click **Load unpacked** and select `apps/extension/dist`.
4. Reload your app on `http://localhost` or `http://127.0.0.1` and click **网络** (Network) in the bottom-right corner.

For development, run `bun run dev` to rebuild after source changes, then reload the extension and the page. Run `bun run typecheck` and `bun test` to check your changes.

Captures live in page memory and reset on reload. Each body is capped at 128 KiB.

Enter one full URL or path per line. A trailing `*` matches a prefix, as in `/api/*`. Path rules skip query parameters. With an empty match list, all Fetch/XHR requests are eligible for capture. Ignore rules take priority and hide existing captures that they exclude.

**Planned** · Let AI agents query captured requests directly.
