FROM node:20-alpine
WORKDIR /app

# Install backend deps
COPY backend/package*.json ./backend/
RUN cd backend && npm install --omit=dev --no-audit --no-fund

# Copy project
COPY backend ./backend
COPY frontend ./frontend
COPY admin ./admin

ENV NODE_ENV=production
ENV PORT=3001
EXPOSE 3001

WORKDIR /app/backend
CMD ["node", "src/index.js"]
