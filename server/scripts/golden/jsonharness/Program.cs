// Golden-vector generator for src/http/json.ts: how ASP.NET Core (System.Text.Json, JsonSerializerDefaults.Web) binds and writes values.
//   dotnet run -c Release -- <output.json>
using System.Text;
using System.Text.Json;
using System.Text.Json.Serialization;

public class Probe
{
    public string S { get; set; } = "unset";
    public int I { get; set; } = -777;
    public long L { get; set; } = -777;
    public double D { get; set; } = -777.5;
    public bool B { get; set; }
    public Guid G { get; set; }
    public DateTime Dt { get; set; }
    public byte[] By { get; set; } = new byte[] { 9 };
    public int? NI { get; set; } = -1;
    public double? ND { get; set; } = -1;
    public Guid? NG { get; set; }
    public DateTime? NDt { get; set; }
    public List<string> Ls { get; set; } = new();
    public List<int> Li { get; set; } = new();
    public Probe Child { get; set; }
}

public static class P
{
    static readonly JsonSerializerOptions Web = new(JsonSerializerDefaults.Web);

    static string Show(Probe p, string prop)
    {
        // render only the property under test, in the same form TS will compare (serialised with the same options)
        if (prop == "D") return p.D.ToString("R", System.Globalization.CultureInfo.InvariantCulture);
        using var doc = JsonDocument.Parse(JsonSerializer.Serialize(p, Web));
        foreach (var pr in doc.RootElement.EnumerateObject())
            if (string.Equals(pr.Name, prop, StringComparison.OrdinalIgnoreCase)) return pr.Value.GetRawText();
        throw new KeyNotFoundException(prop);
    }

    public static void Main(string[] args)
    {
        var cases = new List<object>();
        void Bind(string prop, string rawJson)
        {
            var name = char.ToLowerInvariant(prop[0]) + prop.Substring(1);
            // also try the other-case spelling to prove case-insensitivity
            string body = "{\"" + name + "\":" + rawJson + "}";
            try
            {
                var p = JsonSerializer.Deserialize<Probe>(body, Web);
                cases.Add(new { kind = "bind", prop = name, json = rawJson, ok = true, result = Show(p, prop) });
            }
            catch (Exception e)
            {
                cases.Add(new { kind = "bind", prop = name, json = rawJson, ok = false, result = e.GetType().Name });
            }
        }

        // strings
        foreach (var j in new[] { "\"abc\"", "\"\"", "null", "5", "true", "{}", "[]", "\"\\u00e9\\n\"" }) Bind("S", j);
        // int
        foreach (var j in new[] { "5", "-5", "0", "5.0", "5.5", "\"5\"", "2147483647", "2147483648", "-2147483648", "-2147483649", "1e2", "null", "true", "\"\"" }) Bind("I", j);
        // long
        foreach (var j in new[] { "9007199254740993", "9223372036854775807", "9223372036854775808", "5.0", "\"7\"" }) Bind("L", j);
        // double
        foreach (var j in new[] { "5", "5.5", "-0", "1e3", "1E-7", "\"5.5\"", "\"NaN\"", "\"Infinity\"", "\"-Infinity\"", "null", "true", "1e400", "-1e400", "123456789012345678901234567890", "\"1e2\"", "\" 5\"", "\"5 \"", "\"+5\"", "\"1,5\"", "\"1_0\"", "\".5\"", "\"5.\"", "\"0x10\"" }) Bind("D", j);
        foreach (var j in new[] { "\"+5\"", "\" 5\"", "\"5 \"", "\"5.0\"", "\"1e2\"", "\"-0\"", "\"05\"", "\"\"", "\"2147483648\"" }) Bind("I", j);
        // bool
        foreach (var j in new[] { "true", "false", "\"true\"", "1", "0", "null" }) Bind("B", j);
        // guid
        foreach (var j in new[] { "\"123e4567-e89b-12d3-a456-426614174000\"", "\"123E4567-E89B-12D3-A456-426614174000\"", "\"123e4567e89b12d3a456426614174000\"", "\"{123e4567-e89b-12d3-a456-426614174000}\"", "\"(123e4567-e89b-12d3-a456-426614174000)\"", "\"\"", "\"abc\"", "null", "5", "\"00000000-0000-0000-0000-000000000000\"", "\"123e4567-e89b-12d3-a456-42661417400\"" }) Bind("G", j);
        // datetime
        foreach (var j in new[] {
            "\"2024-03-14T09:25:02\"", "\"2024-03-14T09:25:02.5\"", "\"2024-03-14T09:25:02.1234567\"", "\"2024-03-14T09:25:02.12345678\"", "\"2024-03-14T09:25:02Z\"",
            "\"2024-03-14T09:25:02+05:30\"", "\"2024-03-14T09:25:02.123-08:00\"", "\"2024-03-14\"", "\"2024-03-14 09:25:02\"", "\"2024-03-14T09:25\"", "\"2024-02-30T00:00:00\"",
            "\"0001-01-01T00:00:00\"", "\"9999-12-31T23:59:59.9999999\"", "\"not a date\"", "\"\"", "null", "5", "\"2024-03-14T24:00:00\"", "\"2024-03-14t09:25:02\"", "\" 2024-03-14T09:25:02\"" }) { Bind("Dt", j); Bind("NDt", j); }
        // byte[]
        foreach (var j in new[] { "\"AQID\"", "\"\"", "null", "\"AQI=\"", "\"AQI\"", "\"!!\"", "[1,2,3]", "5" }) Bind("By", j);
        // nullable
        foreach (var j in new[] { "null", "5", "\"5\"" }) Bind("NI", j);
        foreach (var j in new[] { "null", "5.5" }) Bind("ND", j);
        foreach (var j in new[] { "null", "\"123e4567-e89b-12d3-a456-426614174000\"", "\"\"" }) Bind("NG", j);
        // lists
        foreach (var j in new[] { "[\"a\",\"b\"]", "[]", "null", "[1]", "\"a\"", "[null]" }) Bind("Ls", j);
        foreach (var j in new[] { "[1,2]", "[1.5]", "[\"1\"]", "null" }) Bind("Li", j);

        // whole-body behaviours
        void Body(string label, string body)
        {
            try
            {
                var p = JsonSerializer.Deserialize<Probe>(body, Web);
                cases.Add(new { kind = "body", label, body, ok = true, result = JsonSerializer.Serialize(p, Web) });
            }
            catch (Exception e) { cases.Add(new { kind = "body", label, body, ok = false, result = e.GetType().Name }); }
        }
        Body("empty object", "{}");
        Body("unknown props ignored", "{\"zzz\":1,\"s\":\"x\"}");
        Body("case-insensitive", "{\"S\":\"up\",\"I\":3,\"nI\":4}");
        Body("duplicate keys last wins", "{\"s\":\"a\",\"s\":\"b\"}");
        Body("duplicate keys different case", "{\"s\":\"a\",\"S\":\"b\"}");
        Body("nested child", "{\"child\":{\"s\":\"in\",\"i\":9}}");
        Body("array body", "[1]");
        Body("null body", "null");
        Body("string body", "\"x\"");
        Body("trailing comma", "{\"s\":\"a\",}");
        Body("comments", "{\"s\":\"a\"/*c*/}");
        Body("empty", "");

        // serialisation
        var ser = new List<object>();
        foreach (var d in new double[] { 0, 1, -1, 1.5, 0.1, 100, 1e15, 1e16, 1e20, 1e21, 1.5e-5, 1e-6, 1e-7, 123456789.123456789, 12345678901234567890.0, -0.0, 0.30000000000000004, 5e-324, 1.7976931348623157e308, 100.0, 2.5e-10, 1e17, 1e18, 1e19, 123456789012345678.0, 999999999999999.9, 0.0001, 0.001, 0.00012, 0.00001, 0.00001234, 0.000123456789, 1234567890123456.0, 12345678901234567.0, 4.35, 1e2, 3.0e10, 255.0 })
            ser.Add(new { kind = "double", input = d.ToString("R", System.Globalization.CultureInfo.InvariantCulture), bits = BitConverter.DoubleToInt64Bits(d).ToString(), json = JsonSerializer.Serialize(d, Web) });
        foreach (var ticks in new long[] { 638460435020000000, 638460435025000000, 638460435021234567, 638460435020000001, 630822816000000000, 3155378975999999999 })
        {
            foreach (var kind in new[] { DateTimeKind.Unspecified, DateTimeKind.Utc, DateTimeKind.Local })
            {
                var dt = new DateTime(ticks, kind);
                var json = JsonSerializer.Serialize(dt, Web);
                // Local depends on the machine zone; keep only the zone-independent kinds plus the Local output pattern shape
                ser.Add(new { kind = "datetime", ticks = ticks.ToString(), dtKind = kind.ToString(), json, zoneIndependent = kind != DateTimeKind.Local });
            }
        }
        ser.Add(new { kind = "bytes", json = JsonSerializer.Serialize(new byte[] { 0, 1, 2, 250, 255 }, Web) });
        ser.Add(new { kind = "bytes", json = JsonSerializer.Serialize(Array.Empty<byte>(), Web) });
        ser.Add(new { kind = "guid", json = JsonSerializer.Serialize(Guid.Parse("123E4567-E89B-12D3-A456-426614174000"), Web) });
        // built from char codes so the source file never contains U+2028 / lone surrogates
        var odd = string.Concat("<>&'\"", (char)0xe9, (char)0x2028, "\n\t", (char)1, (char)0xd83d, (char)0xde00);
        ser.Add(new { kind = "string", input = odd, json = JsonSerializer.Serialize(odd, Web) });
        var ascii = new StringBuilder(); for (int c = 0x20; c <= 0x7f; c++) ascii.Append((char)c);
        ascii.Append((char)0xa0).Append((char)0xad).Append((char)0xe9).Append((char)0x2028).Append((char)0xfeff).Append((char)0x7ff);
        ser.Add(new { kind = "ascii", input = ascii.ToString(), json = JsonSerializer.Serialize(ascii.ToString(), Web) });
        ser.Add(new { kind = "object", json = JsonSerializer.Serialize(new Probe { S = null, Child = new Probe() }, Web) });
        ser.Add(new { kind = "int", json = JsonSerializer.Serialize(int.MinValue, Web) });
        foreach (var bad in new double[] { double.NaN, double.PositiveInfinity })
        {
            try { ser.Add(new { kind = "nonfinite", input = bad.ToString(), json = JsonSerializer.Serialize(bad, Web), threw = false }); }
            catch (Exception e) { ser.Add(new { kind = "nonfinite", input = bad.ToString(), json = e.GetType().Name, threw = true }); }
        }

        File.WriteAllText(args[0], JsonSerializer.Serialize(new { localTz = TimeZoneInfo.Local.Id, cases, ser }, new JsonSerializerOptions { WriteIndented = true, Encoder = System.Text.Encodings.Web.JavaScriptEncoder.UnsafeRelaxedJsonEscaping }), new UTF8Encoding(false));
        Console.WriteLine($"{cases.Count} bind cases, {ser.Count} serialise cases");
    }
}
