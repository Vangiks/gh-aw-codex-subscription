FROM docker:29.10.2-cli@sha256:61fb9836f5a6413aaf22ca93313c6084e1ce054a9ca65d199540a3e689ec3ace AS cli
FROM ghcr.io/actions/actions-runner:2.339.1@sha256:f27b6b17cac3d21c17d5c04f785d5230fae2f5d728c1aecb2038bbcf2ad3eae7

USER root
RUN apt-get update && apt-get install -y --no-install-recommends \
      iptables iproute2 procps python3-yaml zstd gh \
    && rm -rf /var/lib/apt/lists/* \
    && install -d -m 700 -o runner -g runner /var/lib/gh-aw-codex

# Resume partial downloads (curl exit 18 is not covered by --retry).
RUN for attempt in 1 2 3 4 5; do \
      curl -fsSL --continue-at - --connect-timeout 20 --max-time 300 \
        https://github.com/openai/codex/releases/download/rust-v0.177.4/codex-x86_64-unknown-linux-musl.tar.gz \
        -o /tmp/codex.tar.gz && break; \
    done; \
    echo 'ce7f935d57c42f85e579062da33705e99bd1f88dd174d2abd866db077e63d22c  /tmp/codex.tar.gz' | sha256sum -c - \
    && tar -xzf /tmp/codex.tar.gz -C /tmp codex-x86_64-unknown-linux-musl \
    && install /tmp/codex-x86_64-unknown-linux-musl /usr/local/bin/codex \
    && rm /tmp/codex.tar.gz /tmp/codex-x86_64-unknown-linux-musl

# The runner image includes the static Docker engine but not the Compose plugin.
COPY --from=cli /usr/local/libexec/docker/cli-plugins/docker-compose /usr/local/lib/docker/cli-plugins/docker-compose
ENV ACTIONS_RUNNER_ACTION_ARCHIVE_CACHE=/opt/action-archives
COPY cache_actions.py .github/workflows/subscription-smoke.lock.yml /opt/cache/
RUN python3 /opt/cache/cache_actions.py
COPY smoke.py /opt/probe/
COPY .github/workflows/ /opt/probe/.github/workflows/
COPY --chmod=755 runner.sh /usr/local/bin/subscription-runner
USER runner
WORKDIR /home/runner
ENV PATH="/home/runner/externals/node24/bin:${PATH}"
ENTRYPOINT ["subscription-runner"]
CMD ["status"]
