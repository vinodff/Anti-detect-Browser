FROM node:20-slim

# Install Playwright/Firefox system dependencies
RUN apt-get update && apt-get install -y \
    wget curl gnupg ca-certificates \
    libgtk-3-0 libdbus-glib-1-2 libx11-xcb1 \
    libxcomposite1 libxdamage1 libxrandr2 \
    libgbm1 libasound2 libpangocairo-1.0-0 \
    libatk1.0-0 libatk-bridge2.0-0 \
    libx11-6 libxcb1 libxext6 libxfixes3 \
    libxi6 libxrender1 libxtst6 \
    fonts-liberation fonts-noto-color-emoji \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app

# Copy and install dependencies first (layer cache)
COPY package.json .
RUN npm install

# Install Playwright Firefox browser
RUN npx playwright install firefox
RUN npx playwright install-deps firefox

# Copy source and build
COPY . .
RUN npm run build

ENV NODE_ENV=production
ENV PORT=3002
ENV PROFILES_DIR=/data/profiles

VOLUME ["/data/profiles"]

EXPOSE 3002

CMD ["node", "dist/index.js"]
