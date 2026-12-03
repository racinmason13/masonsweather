'use strict';

const http = require('http');
const fs = require('fs');
const path = require('path');
const { URL } = require('url');

const root = __dirname;
const port = Number(process.env.PORT) || 4173;
const files = new Map([
    ['/', 'livestream.html'],
    ['/livestream', 'livestream.html'],
    ['/livestream/', 'livestream.html'],
    ['/livestream.html', 'livestream.html'],
    ['/livestream.css', 'livestream.css'],
    ['/livestream.js', 'livestream.js'],
    ['/eqlive', 'eqlive.html'],
    ['/eqlive/', 'eqlive.html'],
    ['/eqlive.html', 'eqlive.html'],
    ['/eqlive.css', 'eqlive.css'],
    ['/eqlive.js', 'eqlive.js'],
    ['/site.css', 'site.css'],
    ["/images/Mason's Weather Logo.png", path.join('images', "Mason's Weather Logo.png")]
]);
const mimeTypes = {
    '.css': 'text/css; charset=utf-8',
    '.html': 'text/html; charset=utf-8',
    '.js': 'text/javascript; charset=utf-8',
    '.png': 'image/png'
};

function respond(response, status, contentType, body) {
    response.writeHead(status, {
        'Cache-Control': 'no-store',
        'Content-Length': Buffer.byteLength(body),
        'Content-Type': contentType
    });
    response.end(body);
}

http.createServer((request, response) => {
    const url = new URL(request.url, `http://${request.headers.host || 'localhost'}`);
    if (request.method !== 'GET') {
        respond(response, 405, 'text/plain; charset=utf-8', 'Only GET requests are supported.');
        return;
    }

    let pathname;
    try {
        pathname = decodeURIComponent(url.pathname);
    } catch (error) {
        respond(response, 400, 'text/plain; charset=utf-8', 'Invalid URL path.');
        return;
    }

    const relativePath = files.get(pathname);
    if (!relativePath) {
        respond(response, 404, 'text/plain; charset=utf-8', 'Not found.');
        return;
    }

    const filePath = path.resolve(root, relativePath);
    fs.readFile(filePath, (error, contents) => {
        if (error) {
            respond(response, 500, 'text/plain; charset=utf-8', 'Unable to read the dashboard file.');
            return;
        }
        const contentType = mimeTypes[path.extname(filePath).toLowerCase()] || 'application/octet-stream';
        respond(response, 200, contentType, contents);
    });
}).listen(port, '127.0.0.1', () => {
    console.log(`Mason's Weather livestream dashboard: http://127.0.0.1:${port}/`);
});
