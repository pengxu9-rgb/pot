# Build from the Pot repository root. Does not publish or deploy.
ARG NODE_IMAGE=node@sha256:c3de60bf2f9dd0ac6370e6117950ff62d6e339527e7472301c9c78a017978392
FROM ${NODE_IMAGE}
WORKDIR /app
COPY src/lib/pokemon/googleObjectBackend.cjs src/lib/pokemon/ebayDeletion.cjs src/lib/pokemon/ebayDeletionStore.cjs src/lib/pokemon/ebayDeletionScope.cjs src/lib/pokemon/ebayStateProvenance.cjs src/lib/pokemon/conversationNavigation.cjs src/lib/pokemon/ebayDeletionAuthority.cjs src/lib/pokemon/ebayNotificationFence.cjs src/lib/pokemon/ebayFirestoreDeletion.cjs src/lib/pokemon/ebayDeletionRuntime.cjs ./src/lib/pokemon/
COPY cloud/ebay-deletion/service.cjs cloud/ebay-deletion/firestore-service.cjs cloud/ebay-deletion/admin.cjs ./cloud/ebay-deletion/
USER 65532:65532
ENV PORT=8080
EXPOSE 8080
CMD ["node","cloud/ebay-deletion/service.cjs"]
