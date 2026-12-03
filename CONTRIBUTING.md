# Contributing to Global Soil Explorer

Thank you for contributing to **Global Soil Explorer** (`https://gsoil.vercel.app`)! We welcome bug reports, scientific accuracy improvements, UI/UX refinements, and documentation updates from soil scientists, GIS specialists, and developers.

## Guiding Principles

1. **Scientific Fidelity First**: Never invent soil attributes, alter FAO HWSD v2.0 values, or synthetically interpolate missing/ocean/bedrock pixels. Keep `data/raw/` untouched.
2. **Keep Changes Minimal & Modular**: Match existing architecture, add type hints (Python/TypeScript) and concise docstrings, and keep dependencies minimal.
3. **Verify Every Change**: Run tests and linters before opening a Pull Request.

## Local Development Setup

### Backend (FastAPI + Python 3.11+)
```bash
uv sync --group dev
uv run pytest tests/
```

### Frontend (React + TypeScript + Vite)
```bash
cd frontend
npm install
npm run lint
npm test -- --run
npm run build
```

## Pull Request Checklist

- [ ] Changes stay focused on a single bug fix, dataset fix, or approved feature.
- [ ] New behavior includes unit/integration tests in `tests/` or `frontend/src/test/`.
- [ ] Existing tests, linter checks, and TypeScript builds pass cleanly.
- [ ] Any security-sensitive issue is reported privately via [SECURITY.md](./SECURITY.md) rather than a public PR or issue.

## License Grant

By contributing to this repository, you agree that your contributions will be licensed under the project's [MIT License](./LICENSE).
