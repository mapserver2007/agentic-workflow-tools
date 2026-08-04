# agentic-workflow-tools

Cursor / VS Code 向けのエージェントワークフロー支援ツールをまとめたリポジトリです。

コンシューマのアプリケーションリポジトリには入れず、このツールリポジトリでビルド・配布します。

## Packages

| Package | Description |
|---------|-------------|
| [live-gate-flow](./live-gate-flow/) | skill-kit ワークフローの live gate 進捗を可視化する Cursor / VS Code 拡張 |

## Quick start

```bash
make help
make install-live-gate-flow
```

`install-live-gate-flow` は依存インストール・コンパイル・VSIX パッケージ化まで実行します。生成された `.vsix` を Cursor / VS Code の **Install from VSIX…** で入れてください。

詳細は各パッケージの README を参照してください。

## Develop

リポジトリルートをワークスペースとして開き、`.vscode` の **Run Extension** で Extension Development Host を起動できます。

## License

[Apache License 2.0](./LICENSE)
