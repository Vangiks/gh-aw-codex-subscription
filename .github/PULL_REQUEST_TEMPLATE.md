# Pull Request

## Summary

<!-- Describe what this PR changes and why. -->

## Verification

- [ ] `pnpm run check:project` passes (`format:check`, `lint`, `typecheck`, `build`, `test`)
- [ ] `pnpm run check:workflow` passes
- [ ] `mise run agents && mise run markdown && mise run shell && mise run docker && mise run actions-security && mise run secrets && mise run vulnerabilities` passes
- [ ] If `src/engine.ts` or `src/cli.ts` changed, `engine/codex-subscription.md` was regenerated with `pnpm run build` and committed
- [ ] PR title and commit messages follow Conventional Commits
- [ ] No secrets, tokens, `auth.json`, or consumer-specific logic were added
