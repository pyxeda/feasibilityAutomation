import io, socket, tempfile, unittest
from pathlib import Path
from unittest.mock import patch, MagicMock
import sys
sys.path.insert(0,str(Path(__file__).resolve().parents[1]))
from public_zip import public_url,public_addresses,PinnedHTTPS,download_zip
from fetcher import Downloader,validate_fetch
class PublicZipTests(unittest.TestCase):
    def test_rejects_nonpublic_and_mixed_dns_answers(self):
        for addresses in [['127.0.0.1'],['10.0.0.1'],['169.254.169.254'],['::1'],['::ffff:127.0.0.1'],['93.184.216.34','192.168.1.1']]:
            with self.subTest(addresses=addresses),patch('socket.getaddrinfo',return_value=[(socket.AF_INET,socket.SOCK_STREAM,6,'',(a,443)) for a in addresses]):
                with self.assertRaises(ValueError):public_addresses('source.example')
    def test_rejects_non_https_credentials_ports_and_control_characters(self):
        for url in ['http://example.com/a.zip','https://user:password@example.com/a.zip','https://example.com:444/a.zip','https://example.com/a.zip#fragment','https://example.com/a\n.zip']:
            with self.subTest(url=url),self.assertRaises(ValueError):public_url(url)
    def test_connects_to_validated_ip_without_resolving_again_and_preserves_tls_sni(self):
        context=MagicMock();raw=MagicMock()
        with patch('ssl.create_default_context',return_value=context),patch('socket.create_connection',return_value=raw) as connect,patch('socket.getaddrinfo',side_effect=AssertionError('DNS must not run during pinned connect')):
            connection=PinnedHTTPS('source.example','93.184.216.34',5);connection.connect()
            connect.assert_called_once_with(('93.184.216.34',443),5)
            context.wrap_socket.assert_called_once_with(raw,server_hostname='source.example')
    def test_checks_each_redirect_and_stops_before_private_connection(self):
        response=MagicMock(status=302);response.getheader.return_value='https://internal.example/file.zip'
        connection=MagicMock();connection.getresponse.return_value=response
        with tempfile.TemporaryDirectory() as tmp,patch('public_zip.public_addresses',side_effect=[['93.184.216.34'],ValueError('private')]),patch('public_zip.PinnedHTTPS',return_value=connection) as transport:
            with self.assertRaises(ValueError):download_zip('https://source.example/a.zip',Path(tmp)/'data.zip',Downloader({'maxSeconds':60,'maxDownloadBytes':100}))
            self.assertEqual(transport.call_count,1);connection.close.assert_called()
    def test_download_budget_checked_even_without_content_length(self):
        response=MagicMock(status=200);response.getheader.return_value=None;response.read.side_effect=[b'123456',b'']
        connection=MagicMock();connection.getresponse.return_value=response
        with tempfile.TemporaryDirectory() as tmp,patch('public_zip.public_addresses',return_value=['93.184.216.34']),patch('public_zip.PinnedHTTPS',return_value=connection):
            with self.assertRaisesRegex(ValueError,'budget'):download_zip('https://source.example/a.zip',Path(tmp)/'data.zip',Downloader({'maxSeconds':60,'maxDownloadBytes':5}))
    def test_direct_zip_validation_preserves_existing_provider_validation(self):
        p={'runId':'zip-test','pullMode':True,'source':{'provider':'zip','repository':'https://source.example/images.zip'}}
        self.assertEqual(validate_fetch(p)['source']['provider'],'zip')
        with self.assertRaises(ValueError):validate_fetch({**p,'source':{'provider':'kaggle','repository':'https://source.example/images.zip'}})
if __name__=='__main__':unittest.main()
