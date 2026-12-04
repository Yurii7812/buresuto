import hashlib, pathlib, tempfile, unittest
from native_host import verified, extension_origin, report
from unittest.mock import patch
class Verify(unittest.TestCase):
    def test_extension_origin(self):
        self.assertRegex(extension_origin(),r'^chrome-extension://[a-p]{32}/
        with tempfile.TemporaryDirectory() as tmp:
            root=pathlib.Path(tmp); data=b"\x89PNG\r\n\x1a\nsample"
            p=root/"image.png";p.write_bytes(data);sha=hashlib.sha256(data).hexdigest()
            self.assertEqual(verified(str(p),root,len(data),sha),(data,"png"))
            for size,digest in [(len(data)-1,sha),(len(data),"0"*64)]:
                with self.assertRaises(ValueError): verified(str(p),root,size,digest)
            link=root/"link.png";link.symlink_to(p)
            with self.assertRaises(ValueError): verified(str(link),root,len(data),sha)
            with self.assertRaises(ValueError): verified(str(p),root/"other",len(data),sha)
if __name__=="__main__": unittest.main()
)
    def test_status_report(self):
        board={"items":[{"id":"status","type":"note","title":"BURESUTO_BROWSER_STATUS","body":"{}"}]}
        with patch("native_host.call") as call:
            report({},{},"conversation_not_unique",board)
            self.assertEqual(call.call_args.args[1],"update_items")
            self.assertIn("conversation_not_unique",call.call_args.args[2]["updates"][0]["body"])
            with self.assertRaises(ValueError): report({},{},"untrusted text",board)
    def test_original_only(self):
        with tempfile.TemporaryDirectory() as tmp:
            root=pathlib.Path(tmp); data=b"\x89PNG\r\n\x1a\nsample"
            p=root/"image.png";p.write_bytes(data);sha=hashlib.sha256(data).hexdigest()
            self.assertEqual(verified(str(p),root,len(data),sha),(data,"png"))
            for size,digest in [(len(data)-1,sha),(len(data),"0"*64)]:
                with self.assertRaises(ValueError): verified(str(p),root,size,digest)
            link=root/"link.png";link.symlink_to(p)
            with self.assertRaises(ValueError): verified(str(link),root,len(data),sha)
            with self.assertRaises(ValueError): verified(str(p),root/"other",len(data),sha)
if __name__=="__main__": unittest.main()
