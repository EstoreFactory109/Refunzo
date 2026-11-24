// Golden vectors for TextInfo.ToTitleCase (en-US) as used by PersonDatabase.CreateSubscriberAccount: info.ToTitleCase(name.ToLower()).
//   dotnet run -c Release -- <output.json>
using System.Globalization;
using System.Text;
using System.Text.Json;

public static class P
{
    public static void Main(string[] args)
    {
        var info = new CultureInfo("en-US", false).TextInfo;
        var inputs = new List<string> {
            "john smith", "JOHN SMITH", "o'neil", "o'neil's", "d'angelo", "mcdonald", "macdonald", "jean-luc picard", "mary-jane o'brien-smith", "x1 y2", "a.b.c", "dr. who",
            "john  smith", " leading", "trailing ", "123abc", "abc123def", "hello_world", "it's", "rock'n'roll", "o’neil", "l'oreal paris", "ab", "a", "", " ", "z",
            "john\tsmith\nlee", "smith,john", "(john) [smith]", "john/jane", "jane+john", "élodie dupont", "àéî", "ça va", "straße", "ıstanbul", "ǆ", "ǉubav",
            "abçd", "mañana señor", "o'émile", "iván o'connor-pérez", "van der berg", "de la cruz", "ali bin abu", "nguyen van a", "wang xiaoming",
            "中文 名字", "नमस्ते दुनिया", "josé maría", "a'b'c d'e", "'quoted'", "\"dq\" word", "dash-", "-dash", "o''neil", "a­b c", "ab12cd 34ef", "københavn",
            "ALL CAPS ALREADY", "mIxEd CaSe", "mc'donald", "o'", "'o", "o'n", "john smith jr.", "sri lanka", "😀 emoji name", "naïve café"
        };
        var rows = new List<object>();
        foreach (var s in inputs)
        {
            string lowered = s.ToLower();
            rows.Add(new { input = s, lowered, titled = info.ToTitleCase(lowered), titledRaw = info.ToTitleCase(s) });
        }
        File.WriteAllText(args[0], JsonSerializer.Serialize(new { rows }, new JsonSerializerOptions { WriteIndented = true, Encoder = System.Text.Encodings.Web.JavaScriptEncoder.Create(System.Text.Unicode.UnicodeRanges.All) }), new UTF8Encoding(false));
        Console.WriteLine($"{rows.Count} rows");
    }
}
