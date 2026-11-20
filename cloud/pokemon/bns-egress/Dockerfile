FROM gcr.io/distroless/nodejs22-debian12:nonroot
WORKDIR /app
COPY relay.cjs /app/relay.cjs
ENV NODE_ENV=production
USER nonroot
CMD ["/app/relay.cjs"]
