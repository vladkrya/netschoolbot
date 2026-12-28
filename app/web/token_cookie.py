"""Browser session cookie names and backward-compatible reads."""

COOKIE = "sgoshka_token"
LEGACY_COOKIE = "netschool_token"
SHARED_COOKIE = "sgoshka_browser_token"
LEGACY_SHARED_COOKIE = "netschool_browser_token"


def browser_cookie_name(request):
    # The installed Android WebView still reads and clears the old name.
    if "SGOshkaAndroid/" in request.headers.get("User-Agent", ""):
        return LEGACY_COOKIE
    return COOKIE


def browser_token(request):
    name = browser_cookie_name(request)
    if name == LEGACY_COOKIE:
        return request.cookies.get(LEGACY_COOKIE, "")
    return request.cookies.get(COOKIE, request.cookies.get(LEGACY_COOKIE, ""))


def shared_token(request):
    return request.cookies.get(SHARED_COOKIE, request.cookies.get(LEGACY_SHARED_COOKIE, ""))


def clear_browser_token(response):
    response.del_cookie(COOKIE)
    response.del_cookie(LEGACY_COOKIE)


def clear_shared_token(response):
    response.del_cookie(SHARED_COOKIE, domain="sgoshka.ru")
    response.del_cookie(LEGACY_SHARED_COOKIE, domain="sgoshka.ru")


def set_browser_token(request, response, token, *, max_age=365 * 24 * 3600, secure=None):
    if secure is None:
        secure = request.url.scheme == "https"
    options = dict(max_age=max_age, httponly=True, samesite="Lax", secure=secure)
    response.set_cookie(browser_cookie_name(request), token, **options)
