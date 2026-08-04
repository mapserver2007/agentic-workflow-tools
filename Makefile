LIVE_GATE_FLOW_DIR := live-gate-flow

.PHONY: install-live-gate-flow help

help:
	@echo "Available targets:"
	@echo "  install-live-gate-flow  Install deps, compile, and package the live-gate-flow VSIX"

install-live-gate-flow:
	cd $(LIVE_GATE_FLOW_DIR) && npm install
	cd $(LIVE_GATE_FLOW_DIR) && npm run compile
	cd $(LIVE_GATE_FLOW_DIR) && npx @vscode/vsce package --no-dependencies
	@echo "VSIX ready under $(LIVE_GATE_FLOW_DIR)/ — Install from VSIX in Cursor / VS Code."
