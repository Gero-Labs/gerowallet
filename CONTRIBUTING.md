# Contributing to GeroWallet

Thank you for your interest in contributing to GeroWallet! This document provides guidelines and instructions for contributing.

## Code of Conduct

Please read and follow our [Code of Conduct](CODE_OF_CONDUCT.md).

## Getting Started

### Prerequisites

- Node.js 24.19.0 (24.x)
- npm 11.1.0, matching the clean-install CI job
- Git

### Development Setup

1. Fork the repository
2. Clone your fork:
   ```bash
   git clone https://github.com/YOUR_USERNAME/gerowallet.git
   cd gerowallet
   ```
3. Install dependencies:
   ```bash
   npm ci
   ```
4. Create your environment file (see the README's "Configure Environment"
   for base backend settings and optional integration configuration):
   ```bash
   touch .env.development
   ```
5. Start development server:
   ```bash
   npm run dev
   ```
6. Load extension in Chrome:
   - Navigate to `chrome://extensions/`
   - Enable "Developer mode"
   - Click "Load unpacked"
   - Select the `extension/` folder

## How to Contribute

### Reporting Bugs

1. Check if the bug has already been reported in [Issues](https://github.com/Gero-Labs/gerowallet/issues)
2. If not, create a new issue with:
   - Clear, descriptive title
   - Steps to reproduce
   - Expected vs actual behavior
   - Screenshots if applicable
   - Browser/OS version

### Suggesting Features

1. Check existing [Issues](https://github.com/Gero-Labs/gerowallet/issues) for similar suggestions
2. Create a new issue with:
   - Clear description of the feature
   - Use cases and benefits
   - Any implementation ideas

### Pull Requests

1. Create a new branch from `development`:
   ```bash
   git checkout -b feature/your-feature-name
   ```
2. Make your changes following our coding standards
3. Write or update tests as needed
4. Verify your change. Note that `npm run typecheck` and `npm run lint`
   have tracked diagnostics and are not repository-wide merge gates. Compare
   [the dated baseline](MAINTENANCE.md) and lint every touched code file:
   ```bash
   npx eslint <files you changed>          # what the pre-commit hook enforces
   npm run design:check                    # design ratchet + WCAG contrast
   npx vitest run <specs near your change>
   npm run build:web -- --mode production  # web/SFC build gate
   ```
   `npm run typecheck` (also `typecheck:vue`) checks templates and TypeScript.
   `npm run typecheck:ts` retains the older TypeScript-only diagnostic command. Compare
   diagnostics with the baseline and fix errors introduced by your change.
   Required checks also build background/content/inject bundles; see
   [MAINTENANCE.md](MAINTENANCE.md) for all four checks and clean-install
   reproduction. Generate declarations with a build before comparing type
   diagnostics. For user-visible work, run the relevant real-browser harness
   or `npm run dev` and exercise the change in the browser.
5. Commit with clear messages:
   ```bash
   git commit -m "feat: add new feature description"
   ```
6. Push to your fork and create a Pull Request

### Commit Message Format

We follow [Conventional Commits](https://www.conventionalcommits.org/):

- `feat:` - New features
- `fix:` - Bug fixes
- `docs:` - Documentation changes
- `style:` - Code style changes (formatting, etc.)
- `refactor:` - Code refactoring
- `test:` - Adding or updating tests
- `chore:` - Maintenance tasks

## Coding Standards

### General Guidelines

- Write TypeScript with proper type annotations
- Follow existing code patterns and conventions
- Keep functions small and focused
- Add comments for complex logic
- Use meaningful variable and function names

### Vue Components

- Use Composition API (`<script setup>`) for new components
- Follow Vuetify 4.2 patterns: `modelValue` / `update:modelValue`, native
  activator props, and `await form.validate()` with its `{ valid }` result.
- After asynchronous validation or authentication, recheck the approval scope
  before signing or submitting. Use the shared freshness helpers.
- Use i18n for all user-facing text. Add or update English (`us.ts`), German
  (`de.ts`), Spanish (`es.ts`) and Japanese (`jp.ts`) together in
  `src/plugins/i18n/`. Keep placeholders and plural forms in sync. Run
  `npx vitest run src/plugins/i18n.parity.spec.ts` before opening a PR.
- Keep templates readable with proper indentation

### Security

- **Never log sensitive data** (passwords, keys, mnemonics)
- Validate all user inputs
- Preserve wallet-specific signing boundaries: software signing in the worker,
  trusted-document PRF decryption and device communication where required.
  See [ARCHITECTURE.md](ARCHITECTURE.md).
- Follow existing cryptographic patterns

### Testing

- Write unit tests for utilities and services
- Test edge cases and error conditions
- Ensure tests are deterministic

## Project Structure

```
src/
├── chrome/          # Extension background & messaging
├── modules/         # Feature modules (Vue components)
├── stores/          # State management
├── services/        # Business logic
├── db/              # Database layer
├── api/             # External API integrations
└── shared/          # Reusable utilities
```

## Working with an AI assistant

The repo ships a contributor skill at
[`.claude/skills/gerowallet-dev/`](.claude/skills/gerowallet-dev/SKILL.md). Claude Code
picks it up automatically on a fresh clone; you can also invoke it with
`/gerowallet-dev`. It covers the build loop, the extension's execution contexts,
stores and IndexedDB, the design ratchet, i18n, the supported chains, signing and
security invariants, and which of this repo's checks actually gate a merge.
It is plain Markdown, so it reads fine without any AI tooling.

## Need Help?

- Review the [README](README.md) for setup instructions
- Check [CLAUDE.md](CLAUDE.md) for detailed technical documentation
- Ask questions in [Issues](https://github.com/Gero-Labs/gerowallet/issues)

## License and contributor terms

The project is published under a [source-available, Non-Commercial license](LICENSE) (Copyright A.D. Labs). Once merged, your contribution is distributed to everyone else under that license.

By submitting a contribution (a pull request, a patch, or anything else you intend to be included in this repository), you agree that:

1. **You keep the copyright in your contribution.** Nothing here transfers ownership.
2. **You license it to A.D. Labs.** You grant A.D. Labs, and its successors and assigns, a perpetual, worldwide, non-exclusive, royalty-free, irrevocable license to use, reproduce, modify, prepare derivative works of, publicly display, publicly perform, sublicense and distribute your contribution, in source or any other form, for any purpose, including commercial use, and to license it to others under the project's license or any other terms A.D. Labs chooses.
3. **You license your patents.** You grant A.D. Labs, and everyone who receives the project from A.D. Labs, a perpetual, worldwide, non-exclusive, royalty-free, irrevocable license under any patent claims you own or control that your contribution, alone or combined with the project, would otherwise infringe.
4. **You have the right to contribute it.** The contribution is your own original work, or you have the right to submit it on these terms. If your employer owns rights in what you create, you have their permission. If any part comes from someone else, you say so in the pull request and name its license.
5. **No warranty.** You provide the contribution "as is" and are not required to support it.

If you cannot agree to these terms, please open an issue instead of a pull request.

Contributions made while the project was under the Apache License 2.0 remain under that license; see [NOTICE](NOTICE) and [LICENSES/Apache-2.0.txt](LICENSES/Apache-2.0.txt).
