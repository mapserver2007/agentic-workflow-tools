LIVE_GATE_FLOW_DIR := live-gate-flow

.PHONY: build-live-gate-flow build-live-gate-flow-vsix help

help:
	@echo "Available targets:"
	@echo "  build-live-gate-flow       Install deps and compile live-gate-flow"
	@echo "  build-live-gate-flow-vsix  Build and package the live-gate-flow VSIX"

build-live-gate-flow:
	cd $(LIVE_GATE_FLOW_DIR) && npm install
	cd $(LIVE_GATE_FLOW_DIR) && npm run compile

build-live-gate-flow-vsix: build-live-gate-flow
	cd $(LIVE_GATE_FLOW_DIR) && npx @vscode/vsce package --no-dependencies
	@echo "VSIX ready: $(LIVE_GATE_FLOW_DIR)/live-gate-flow-<version>.vsix — Install from VSIX in Cursor / VS Code."
