# copilot-provider

A small Node.js/TypeScript proxy for GitHub Copilot CAPI.

It serves the Responses API for Codex (gpt models), grok-build (grok
models) and pi (`openai-responses` custom provider), and exposes only these endpoints:

- `GET /` and `HEAD /` (health check; grok-build prewarms with `GET /`)
- `POST /responses`
- `POST /chat/completions` (OpenAI Chat Completions API, streaming or not)
- `POST /v1/images/generations`, `POST /v1/images/edits` (OpenAI Images API, e.g.
  `gpt-image-2.5-flare`; edits take multipart form data)
- `POST /v1/systemone` (TypeSafe System One decisions API, e.g.
  `microsoft-decision-1`)
- `POST /embeddings` (OpenAI Embeddings API, e.g. `text-embedding-3-small`)

CAPI's embeddings endpoint differs from OpenAI's, and the proxy does not paper
over it — requests and responses pass through unchanged:

- `input` must be an array of strings. A plain string or token arrays get
  `400 Bad Request` (text/plain).
- `encoding_format: "base64"` is ignored; embeddings are always float arrays.
- The response has only `data` and `usage` (no top-level `object` / `model`).
- `dimensions` is honoured.

Request bodies are not validated. The proxy adds the CAPI authentication and
device headers, and forwards response streams directly, except that
`/responses` SSE output item IDs are kept stable per `output_index` throughout
each response, including its terminal output array.

Requires Node.js >= 24.

```sh
npm install
npm run build          # tsc → dist/
npm run setup-device   # prints VSCODE_MACHINE_ID / EDITOR_DEVICE_ID for .env
npm run auth           # GitHub device flow → prints CAPI_TOKEN for .env
npm run gen-keys       # writes client API keys to keys.json
npm start              # node dist/index.js on $PORT (default 4141)
```

The CAPI token and GitHub Enterprise host can come from the environment
(`CAPI_TOKEN`, `CAPI_GHE_HOST`) or from command-line arguments, which take
precedence. They are deliberately not `GITHUB_TOKEN` / `GH_TOKEN`, which other
tools pick up as a general-purpose GitHub PAT:

```sh
node --env-file-if-exists=.env dist/index.js --capi-token "$TOKEN" --capi-ghe-host ghe.example.com --port 4141
```

See [docs/design.md](docs/design.md) for the request contract and
[.env.example](.env.example) for configuration.
