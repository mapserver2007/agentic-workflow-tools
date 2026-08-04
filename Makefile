LIVE_GATE_FLOW_DIR := live-gate-flow

.PHONY: build-live-gate-flow install-live-gate-flow help

help:
	@echo "Available targets:"
	@echo "  build-live-gate-flow    Install deps and compile live-gate-flow"
	@echo "  install-live-gate-flow  Build and package the live-gate-flow VSIX"

build-live-gate-flow:
	cd $(LIVE_GATE_FLOW_DIR) && npm install
	cd $(LIVE_GATE_FLOW_DIR) && npm run compile

install-live-gate-flow: build-live-gate-flow
	cd $(LIVE_GATE_FLOW_DIR) && npx @vscode/vsce package --no-dependencies
	@echo "VSIX ready under $(LIVE_GATE_FLOW_DIR)/ — Install from VSIX in Cursor / VS Code."
