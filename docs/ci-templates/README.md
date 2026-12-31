# CI templates

Move `ci.yml` and `publish.yml` into `.github/workflows/` to enable.
They live here because the pushing token lacks the GitHub `workflow`
scope; enabling them needs a token or web-UI commit with that scope.
Until then, run `npm run test:wasm && npm test && cargo test --release`
before pushing, which is what CI would run.
