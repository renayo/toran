FROM node:20-bookworm-slim
# ImageMagick is only used for importing photos from the data folder's "import" folder
RUN apt-get update && apt-get install -y --no-install-recommends imagemagick && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY server.js ./
COPY public ./public
ENV TORAN_DATA=/data PORT=8080
VOLUME /data
EXPOSE 8080
CMD ["node", "server.js"]
