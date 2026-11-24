// Emits GUIDs sorted by System.Data.SqlTypes.SqlGuid.CompareTo (the SQL Server uniqueidentifier ordering used by MAX/ORDER BY).
using System.Data.SqlTypes;
using System.Text.Json;

var rnd = new Random(12345);
var list = new List<Guid>();
for (int i = 0; i < 400; i++) { var b = new byte[16]; rnd.NextBytes(b); list.Add(new Guid(b)); }
// groups that tie on the trailing groups, to exercise every comparison level
for (int i = 0; i < 100; i++) { var b = list[i].ToByteArray(); var c = list[(i * 7 + 3) % 400].ToByteArray(); for (int k = 6; k < 16; k++) if (i % 3 != 0) b[k] = c[k]; list.Add(new Guid(b)); }
for (int i = 0; i < 100; i++) { var b = list[i].ToByteArray(); var c = list[(i * 5 + 1) % 400].ToByteArray(); for (int k = 4; k < 16; k++) b[k] = c[k]; list.Add(new Guid(b)); }
list.Add(Guid.Parse("1999f604-928c-472c-99bb-ffff6a3a4ad8"));
list.Add(Guid.Empty);
list.Add(Guid.Parse("ffffffff-ffff-ffff-ffff-ffffffffffff"));
var sorted = list.Select(g => new SqlGuid(g)).OrderBy(x => x).Select(x => x.Value.ToString()).Distinct().ToArray();
var shuffled = sorted.OrderBy(_ => rnd.Next()).ToArray();
File.WriteAllText(args[0], JsonSerializer.Serialize(new { shuffled, sortedAscending = sorted }));
Console.WriteLine($"{sorted.Length} guids");
