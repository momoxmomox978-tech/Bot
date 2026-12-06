function applyCors(req, res) {
    const origin = req.headers.origin;
    let pathname = '';
    try {
        pathname = new URL(req.url, 'http://localhost').pathname;
    } catch {}
    const cookieRoute = ['/api/login', '/api/session', '/api/logout'].includes(pathname);

    if (!cookieRoute) {
        res.setHeader('Access-Control-Allow-Origin', '*');
    } else if (origin && ALLOWED_ORIGINS.includes(origin)) {
        res.setHeader('Access-Control-Allow-Origin', origin);
        res.setHeader('Access-Control-Allow-Credentials', 'true');
        res.setHeader('Vary', 'Origin');
    } else {
        res.setHeader('Access-Control-Allow-Origin', '*');
    }

    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Accept, Authorization, X-Device-Id');
}
