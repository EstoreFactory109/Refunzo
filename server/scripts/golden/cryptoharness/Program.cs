using System.Runtime.Serialization;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;

// Same logic as EncryptionCommon.Encrypt<string> + FormatterCommon.GetBytesFromObject<string>, but with THROW-AWAY TEST key/IV
// passed on the command line (never the production constants).
static class Harness
{
    static byte[] Serialize(string s)
    {
        var ms = new MemoryStream();
        new DataContractSerializer(typeof(string)).WriteObject(ms, s);
        ms.Position = 0;
        return ms.ToArray();
    }
    static byte[] Encrypt(string s, string key, string iv)
    {
        Aes aes = Aes.Create();
        aes.BlockSize = 128; aes.KeySize = 192;
        aes.Key = Encoding.UTF8.GetBytes(key).Take(24).ToArray();
        aes.IV = Encoding.UTF8.GetBytes(iv).Take(16).ToArray();
        aes.Padding = PaddingMode.PKCS7;
        var buf = Serialize(s);
        return aes.CreateEncryptor().TransformFinalBlock(buf, 0, buf.Length);
    }
    public static void Main(string[] args)
    {
        string key = args[1], iv = args[2];
        string[] inputs = {
            "", "a", "abc", "pa$$w0rd", "a&b<c>d\"e'f", "line1\r\nline2", "cr\ronly", "tab\there", "nl\nonly",
            "" + (char)0x01 + "ctrl", "" + (char)0x1f, "\u00fcn\u00ef " + (char)0x65e5 + (char)0x672c + (char)0x8a9e + " " + char.ConvertFromUtf32(0x1F600),
            "  spaced  ", "" + (char)0xA0 + "nbsp", "]]>", "<script>alert(1)</script>", "0123456789abcdef", "0123456789abcde", "x" + (char)0x7f + "del",
            "" + (char)0x2028 + "ls", "" + (char)0xFFFE, new string('a', 100),
        };
        var rows = new List<object[]>();
        foreach (var s in inputs)
        {
            string xml = null, hex = null, err = null;
            try { xml = Encoding.UTF8.GetString(Serialize(s)); hex = Convert.ToHexString(Encrypt(s, key, iv)); }
            catch (Exception e) { err = e.GetType().Name; }
            rows.Add(new object[] { s, xml, hex, err });
        }
        File.WriteAllText(args[0], JsonSerializer.Serialize(rows, new JsonSerializerOptions { Encoder = System.Text.Encodings.Web.JavaScriptEncoder.UnsafeRelaxedJsonEscaping }));
        Console.WriteLine($"rows: {rows.Count}");
    }
}
