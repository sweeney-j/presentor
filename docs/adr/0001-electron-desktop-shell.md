# Run the Stage in an Electron desktop shell

Most web-based presentation tools run in a standard browser tab, but browser cross-origin security prevents a host page from intercepting keyboard navigation once focus enters an embedded Target App and blocks apps that send `X-Frame-Options` or restrictive CSP headers. Because Presentor is strictly a local presenter tool rather than a publicly hosted deck viewer, we run the Stage in Electron so it can embed unmodified Target Apps without framing restrictions and capture presenter shortcuts at the window level regardless of focus.
