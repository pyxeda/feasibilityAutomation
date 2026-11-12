"""Public ZIP transport: connect to validated IPs, preserving TLS hostname validation."""
import http.client, ipaddress, socket, ssl, urllib.parse
from pathlib import Path

def public_url(url):
    p=urllib.parse.urlsplit(url)
    if p.scheme!='https' or not p.hostname or p.username or p.password or p.port not in (None,443) or p.fragment:
        raise ValueError('ZIP source must use public HTTPS without credentials or fragments')
    if any(ord(c)<33 or ord(c)==127 for c in url):raise ValueError('Invalid URL characters')
    return p

def public_addresses(host):
    addresses=list(dict.fromkeys(item[4][0] for item in socket.getaddrinfo(host,443,type=socket.SOCK_STREAM)))
    if not addresses:raise ValueError('Source hostname did not resolve')
    for address in addresses:
        ip=ipaddress.ip_address(address)
        if not ip.is_global or ip.is_multicast or ip.is_unspecified or ip.is_reserved or (ip.version==6 and ip.ipv4_mapped and not ip.ipv4_mapped.is_global):
            raise ValueError('ZIP source resolves to a non-public network address')
    return addresses

class PinnedHTTPS(http.client.HTTPSConnection):
    def __init__(self,host,address,timeout):
        super().__init__(host,timeout=timeout,context=ssl.create_default_context());self.address=address
    def connect(self):
        # An IP literal here prevents a second hostname lookup between validation and connection.
        raw=socket.create_connection((self.address,443),self.timeout)
        try:self.sock=self._context.wrap_socket(raw,server_hostname=self.host)
        except BaseException:raw.close();raise

def download_zip(url,path,downloader):
    for redirects in range(6):
        parsed=public_url(url);addresses=public_addresses(parsed.hostname);downloader.check_time()
        connection=PinnedHTTPS(parsed.hostname,addresses[0],min(60,downloader.limits['maxSeconds']))
        try:
            connection.request('GET',urllib.parse.urlunsplit(('', '', parsed.path or '/',parsed.query,'')),headers={'User-Agent':'Schovia-Feasibility/1.0','Accept-Encoding':'identity'})
            response=connection.getresponse()
            if response.status in (301,302,303,307,308):
                location=response.getheader('Location')
                if not location or redirects==5:raise ValueError('ZIP redirect limit exceeded or missing destination')
                url=urllib.parse.urljoin(url,location);continue
            if response.status!=200:raise ValueError(f'ZIP source returned HTTP {response.status}')
            length=response.getheader('Content-Length')
            if length and int(length)>downloader.limits['maxDownloadBytes']:raise ValueError('Download byte budget exceeded')
            with Path(path).open('wb') as target:
                while chunk:=response.read(1024**2):
                    downloader.check_time();downloader.total+=len(chunk)
                    if downloader.total>downloader.limits['maxDownloadBytes']:raise ValueError('Download byte budget exceeded')
                    target.write(chunk)
            return url
        finally:connection.close()
    raise ValueError('ZIP redirect limit exceeded')
