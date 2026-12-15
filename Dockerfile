FROM nginx:1.27-alpine
ENV PORT=8000
COPY nginx.conf.template /etc/nginx/templates/default.conf.template
COPY index.html /usr/share/nginx/html/index.html
COPY Curso/*.pdf /usr/share/nginx/html/Curso/
EXPOSE 8000
