# Contributing to TalosAI

Talos is an early project. Help with setup, examples, error messages, source citations,
and small bug fixes is welcome. Read the [README](README.md) and
[code of conduct](CODE_OF_CONDUCT.md) before starting.

## Find something to work on

Check [open issues](https://github.com/SamarthKumar3/TalosAI/issues). For a larger change,
open an issue first so we can agree on the approach. Include what you want to do and
why it helps a user. You can also report a setup problem without submitting code.

## Report a bug

Include your operating system, Python version, Talos version or commit, the steps you
followed, and the expected and actual result. Use a small public repository or synthetic
files when possible. Remove keys, private conversations, personal information, and
private source code from logs and screenshots.

For security vulnerabilities, follow [SECURITY.md](SECURITY.md) instead of opening a public issue.

## Work on the code

Fork the repository, clone your fork, create a branch, and activate a Python virtual
environment. Python 3.12 is the tested development version.

The Python package is in `src/talos/`. The browser app is in `apps/web/`. Keep shared
agent behavior in Python so the SDK, terminal and browser use the same implementation.

For Python changes:

```sh
python -m pip install -e ".[cli,service,telemetry,dev]"
python -m compileall -q src migrations
python -m ruff check src migrations
python -m ruff format --check src migrations
python -m mypy
```

For browser changes, use Node.js 24. From `apps/web`:

```sh
npm ci
npm run typecheck
npm run lint
npm run build
```

For local service changes, Docker and Compose are needed. From the repository root:

```sh
docker compose --env-file .env.example -f docker-compose.dev.yaml config --quiet
```

The public repository currently runs source, build, dependency, secret and image checks
in CI. It does not include the maintainer's private regression suite. Include a small,
safe reproduction or verification example with behavior changes. Do not remove checks
or weaken security settings to get a passing build.

## Send a pull request

- Keep the change focused and explain the user-visible problem and result.
- Include the checks you ran, any setup or migration impact, and remaining limitations.
- Update the README or examples when a user-facing command changes.
- For UI changes, include a screenshot using public or synthetic data.
- Do not commit `.env`, `talos.yaml`, `.talos/`, credentials, generated files or private data.

Use a title such as `fix: explain a missing model key` or `docs: clarify Linux setup`.
Sign off your commits with `git commit -s` to certify your contribution under the
[Developer Certificate of Origin](https://developercertificate.org/).
Contributions are made under the project's [Apache 2.0 license](LICENSE).

The maintainer reviews changes before merging. There is no guaranteed review timeframe.
