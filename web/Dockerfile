# Dependency manifest without "scripts": the npm ci layer below (~1.7GB) is
# cached by the exact files copied into it, so editing an npm script (e.g.
# adding a test file to "test") used to force a full reinstall and a full
# re-upload of that layer on the next deploy. BuildKit keys the COPY --from
# below on file content, so an unchanged dependency set reuses the cached layer.
FROM node:20-alpine AS manifest
WORKDIR /m
COPY package.json package-lock.json ./
RUN node -e "const fs=require('fs');const p=JSON.parse(fs.readFileSync('package.json','utf8'));delete p.scripts;fs.writeFileSync('package.json',JSON.stringify(p,null,2)+'\\n')"

FROM node:20-alpine

WORKDIR /app

COPY --from=manifest /m/package.json /m/package-lock.json ./
# Dependencies' own install scripts still run; only this app's scripts are gone.
RUN npm ci

COPY . .
# This app's postinstall (dropped from the manifest above), run now that
# scripts/ and the real package.json are in place.
RUN node scripts/copy-pdf-worker.mjs

# Build-time only — `prisma generate` just needs a well-formed value (no live
# connection), and `next build` inlines NEXT_PUBLIC_* into client bundles.
# The real values are supplied again at container start via `environment:`,
# which overrides these.
ARG DATABASE_URL="postgresql://placeholder:placeholder@localhost:5432/placeholder"
ARG NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY
ARG NEXT_PUBLIC_CLERK_SIGN_IN_URL=/sign-in
ARG NEXT_PUBLIC_CLERK_SIGN_UP_URL=/accept-invite
ARG NEXT_PUBLIC_CLERK_AFTER_SIGN_IN_URL=/whats-new
ARG NEXT_PUBLIC_CLERK_AFTER_SIGN_OUT_URL=/
ARG NEXT_PUBLIC_APP_URL
ENV DATABASE_URL=$DATABASE_URL \
    NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY=$NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY \
    NEXT_PUBLIC_CLERK_SIGN_IN_URL=$NEXT_PUBLIC_CLERK_SIGN_IN_URL \
    NEXT_PUBLIC_CLERK_SIGN_UP_URL=$NEXT_PUBLIC_CLERK_SIGN_UP_URL \
    NEXT_PUBLIC_CLERK_AFTER_SIGN_IN_URL=$NEXT_PUBLIC_CLERK_AFTER_SIGN_IN_URL \
    NEXT_PUBLIC_CLERK_AFTER_SIGN_OUT_URL=$NEXT_PUBLIC_CLERK_AFTER_SIGN_OUT_URL \
    NEXT_PUBLIC_APP_URL=$NEXT_PUBLIC_APP_URL

RUN npx prisma generate

# next build's type-check pass on this app's size needs a bigger heap than
# Node's default (~2GB) or it OOMs mid-build.
ENV NODE_OPTIONS=--max-old-space-size=4096
# Drop next build's own compile cache (several hundred MB) in the same layer:
# `next start` never reads it, and this layer changes on every deploy, so
# leaving it in made each deploy upload/download it in full. Next recreates
# .next/cache/images at runtime for image optimization (container runs as root).
RUN npm run build && rm -rf .next/cache

# The full commit this image was built from, read by /api/health
# (lib/health.ts). Declared after `next build` so a new commit only adds these
# small layers and the cached build layers above are reused. The build workflow
# (.github/workflows/build.yml) and scripts/deploy-vps.sh pass it; a homelab
# build doesn't, and /api/health then reports commit: null.
ARG GIT_COMMIT=""
ENV GIT_COMMIT=$GIT_COMMIT
LABEL org.opencontainers.image.revision=$GIT_COMMIT

EXPOSE 3000

CMD ["sh", "-c", "npx prisma migrate deploy && npx tsx prisma/seed.ts && npm run start"]
