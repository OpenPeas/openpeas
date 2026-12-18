# Mosquitto: Alpine's mosquitto 2.1.2 (the same version the tests use) plus a small plugin, pp_internal_only:
# the broker admin identity and the account service identity may only log in on the internal port 1883; the WebSocket port used by devices (8083, exposed through the reverse proxy) always rejects them.
# The base image is pinned by version and digest. The entrypoint script lives in the image; the configuration is generated into a volume by broker-conf (scripts/broker-setup.sh in the account service image).
FROM alpine:3.24@sha256:f59abe656b692d901e184be3445e084786602108599d2a51d229c0f5a48c71bf AS build
RUN apk add --no-cache gcc=15.2.0-r5 musl-dev=1.2.6-r3 mosquitto-dev=2.1.2-r1
COPY pp_internal_only.c /src/
RUN gcc -shared -fPIC -O2 -Wall -Wextra -Werror -o /src/pp_internal_only.so /src/pp_internal_only.c

FROM alpine:3.24@sha256:f59abe656b692d901e184be3445e084786602108599d2a51d229c0f5a48c71bf
RUN apk add --no-cache mosquitto=2.1.2-r1 tini=0.19.0-r3
COPY --from=build /src/pp_internal_only.so /usr/lib/pp_internal_only.so
COPY entrypoint.sh /pp/entrypoint.sh
EXPOSE 1883 8083
ENTRYPOINT ["/sbin/tini", "--", "sh", "/pp/entrypoint.sh"]
