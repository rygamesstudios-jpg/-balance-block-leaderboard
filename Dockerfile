FROM node:20-alpine
WORKDIR /app
COPY package.json ./
COPY leaderboard.mjs ./
RUN mkdir -p /data
ENV DATA_DIR=/data
ENV HOST=0.0.0.0
ENV PORT=8787
EXPOSE 8787
CMD ["node", "leaderboard.mjs"]
