FROM docker:29.10.2-cli@sha256:61fb9836f5a6413aaf22ca93313c6084e1ce054a9ca65d199540a3e689ec3ace AS cli
FROM ghcr.io/actions/actions-runner:2.339.1@sha256:f27b6b17cac3d21c17d5c04f785d5230fae2f5d728c1aecb2038bbcf2ad3eae7

USER root
SHELL ["/bin/bash", "-o", "pipefail", "-c"]
RUN apt-get update && apt-get install -y --no-install-recommends \
      iptables iproute2 procps ripgrep zstd gh \
    && rm -rf /var/lib/apt/lists/* \
    && install -d -m 700 -o runner -g runner /var/lib/gh-aw-codex

# Install the complete distribution. The standalone binary can discover MCP
# tools but cannot call them on models that require codex-code-mode-host.
RUN for _ in 1 2 3 4 5; do \
      curl -fsSL --continue-at - --connect-timeout 20 --max-time 300 \
        https://github.com/openai/codex/releases/download/rust-v0.177.4/codex-package-x86_64-unknown-linux-musl.tar.gz \
        -o /tmp/codex.tar.gz && break; \
    done; \
    echo '5723c51c71532ed4b14f842a1378b1662ec893164613f639aa61a6bdb13248e9  /tmp/codex.tar.gz' | sha256sum -c - \
    && mkdir /opt/codex \
    && tar -xzf /tmp/codex.tar.gz --no-same-owner -C /opt/codex \
    && test -x /opt/codex/bin/codex-code-mode-host \
    && test -x /opt/codex/bin/codex-exec-server \
    && ln -s /opt/codex/bin/codex /usr/local/bin/codex \
    && rm /tmp/codex.tar.gz

# The runner image includes the static Docker engine but not the Compose plugin.
COPY --from=cli /usr/local/libexec/docker/cli-plugins/docker-compose /usr/local/lib/docker/cli-plugins/docker-compose
ENV ACTIONS_RUNNER_ACTION_ARCHIVE_CACHE=/opt/action-archives
ENV PATH="/home/runner/externals/node24/bin:${PATH}"
COPY .build/cache.json /opt/cache.json
COPY src/runner.ts /opt/subscription/src/
RUN node /opt/subscription/src/runner.ts
COPY src/auth.ts src/engine.ts src/sandbox.ts /opt/subscription/src/
COPY --chmod=755 entrypoint.sh /usr/local/bin/subscription-runner
USER runner
WORKDIR /home/runner
ENTRYPOINT ["subscription-runner"]
CMD ["status"]
