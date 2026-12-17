FROM node:20-alpine
ENV NODE_ENV=production
WORKDIR /app
COPY package*.json ./
RUN npm ci --omit=dev
COPY server.js index.html ./
COPY audio ./audio
COPY Curso/*.pdf ./Curso/
EXPOSE 8000
CMD ["node", "server.js"]
