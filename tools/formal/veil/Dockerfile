# What Veil and the programs that it makes of a model are built with (veil.sh).
FROM ubuntu:24.04@sha256:541f4bc68ba6724c7bbf055e3f8e9fd1be134f690a5521a22e7904249ed82f09
RUN apt-get update \
	&& DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends \
		ca-certificates clang curl git libc++-dev libc++abi-dev lld unzip zstd \
	&& rm -rf /var/lib/apt/lists/*
# The version in lean-toolchain, which is the one that Veil's release asks for.
RUN curl -fsSL --retry 3 -o /lean.tar.zst \
		https://github.com/leanprover/lean4/releases/download/v4.36.0/lean-4.36.0-linux.tar.zst \
	&& echo "2b7ab1ed8b92d2e6abfaf41344823b510064dbc9c0260cac73eb496ab2dea6eb  /lean.tar.zst" | sha256sum -c - \
	&& mkdir /lean && tar --zstd -xf /lean.tar.zst -C /lean --strip-components=1 && rm /lean.tar.zst
ENV PATH="/lean/bin:${PATH}"
