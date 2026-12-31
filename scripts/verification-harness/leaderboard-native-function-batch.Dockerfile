# Qualification client only. Never a production database/engine image.
FROM docker.io/library/node@sha256:0e5f906573693feaa1e21057ebdcfdb5bd5021f050b2dc7c9deceb629c7da2a8 AS node_runtime
FROM ghcr.io/supabase/postgres@sha256:178f0976b54a39237096bfa310c1a352dbc82fb1b08dda45cdb8acb5d40c1426
USER root
# The build never waits on one Ubuntu mirror (2026-11-19). archive.ubuntu.com
# stalled this step past its 8 minutes from 06:33 UTC; pinning the in-region
# azure mirror instead then failed outright on runners that cannot reach it.
# The packages come through the one CI entry point (scripts/ci/ubuntu-apt.sh)
# and its one mirror list (scripts/ci/ubuntu-apt-mirrors.txt), the same ones
# every workflow uses: the sources read a multi-host mirror list, idle fetches
# fail over, each attempt is bounded and a retry starts on a different host.
COPY ubuntu-apt.sh ubuntu-apt-mirrors.txt /opt/ca-apt/
# The packages an earlier build of this same base downloaded, or none (2026-12-30).
COPY debs/ /opt/ca-apt/debs/
RUN UBUNTU_APT_IMAGE=1 UBUNTU_APT_ATTEMPTS=2 UBUNTU_APT_ATTEMPT_SECONDS=150 \
      bash /opt/ca-apt/ubuntu-apt.sh install build-essential libssl-dev bison flex perl bzip2 pkg-config \
 && rm -rf /var/lib/apt/lists/* /opt/ca-apt
COPY --from=node_runtime /usr/local/bin/node /usr/local/bin/node
COPY postgresql-17.11.tar.bz2 /opt/native-build/source.tar.bz2
COPY pg_dump-batched.c /opt/native-build/pg_dump-batched.c
# Stock recursive prerequisites rebuild the same common/port archives.
# Serialize both builds so libpq is never linked against a partial archive.
RUN cd /opt/native-build && echo 'dd27f2b3c59e73ed14aa3324901242bf69a032a6347805f274e6260322d42979  source.tar.bz2' | sha256sum -c - && tar -xjf source.tar.bz2 && cd postgresql-17.11 && echo '8576b36741608e0a956b51e98e1b41b76877a95eb9091300b66c2eaa0faf78f8  src/bin/pg_dump/pg_dump.c' | sha256sum -c - && ./configure --prefix=/opt/lb-native --without-icu --without-readline --without-zlib --without-lz4 --without-zstd --with-ssl=openssl LDFLAGS='-Wl,-rpath,/opt/lb-native/lib' && make -C src/backend generated-headers && make -C src/bin/pg_dump -j1 && make -C src/interfaces/libpq install && mkdir -p /opt/lb-native/bin && cp src/bin/pg_dump/pg_dump /opt/lb-native/bin/pg_dump-stock && cp /opt/native-build/pg_dump-batched.c src/bin/pg_dump/pg_dump.c && make -C src/bin/pg_dump -j1 && cp src/bin/pg_dump/pg_dump /opt/lb-native/bin/pg_dump && rm -rf /opt/native-build
LABEL io.smarter.leaderboard.native-source="8576b36741608e0a956b51e98e1b41b76877a95eb9091300b66c2eaa0faf78f8"
