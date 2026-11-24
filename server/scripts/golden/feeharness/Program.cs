using System.Globalization;
using System.Text;

// Harness: the CalculateFees method below is copied VERBATIM from FeeProtectorDatabase.cs (only 'private' -> 'static').
static class Harness
{
    static string F(double d) => d.ToString("R", CultureInfo.InvariantCulture);

    static double[] AusL = { 0, 10, 20, 20.5, 21, 33, 33.5, 34, 45, 45.5, 46, 61, 61.5, 62, 105, 105.5, 106, 200 };
    static double[] AusM = { 0, 10, 15, 15.5, 16, 23, 23.5, 24, 34, 34.5, 35, 46, 46.5, 47, 60, 60.5, 61, 100 };
    static double[] AusS = { 0, 1, 1.5, 2.5, 3, 5, 5.5, 26, 26.5, 27, 46, 46.5, 47, 60, 60.5, 61, 100 };
    static double[] AusW = { -1, 0, 0.5, 100, 400, 499, 500, 501, 1000, 4499, 4500, 4501, 5000, 9499, 9500, 9501, 10000, 14499, 14500, 14501, 15000, 19499, 19500, 19501, 20000, 24999, 25000, 25001, 30000, 100000 };

    static double[] UsL = { 0, 5, 10, 15, 15.5, 17, 18, 18.5, 30, 59, 60, 60.5, 100, 107, 108, 108.5, 120 };
    static double[] UsM = { 0, 5, 11, 12, 13, 14, 15, 30, 60 };
    static double[] UsS = { 0, 0.5, 0.75, 0.8, 1, 7, 8, 8.5, 20, 40, 90 };
    static double[] UsW = { -1, 0, 0.1, 0.25, 0.375, 0.5, 0.75, 1, 1.0001, 2, 3, 3.5, 20, 50, 89.9, 90, 90.5, 100, 150 };

    static double Pick(Random r, double[] interesting, double max)
        => r.NextDouble() < 0.85 ? interesting[r.Next(interesting.Length)] : Math.Round(r.NextDouble() * max, r.Next(0, 4));

    public static void Main(string[] args)
    {
        var rnd = new Random(42);
        var sb = new StringBuilder();
        sb.Append("[\n");
        bool first = true;
        void Emit(string region, double l, double m, double s, double w, string cat)
        {
            double res = CalculateFees(region, l, m, s, w, cat);
            if (!first) sb.Append(",\n");
            first = false;
            sb.Append($"[\"{region}\",{F(l)},{F(m)},{F(s)},{F(w)},{(cat == null ? "null" : "\"" + cat + "\"")},{F(res)}]");
        }
        // 1) Every boundary combination on the dimension axes with a handful of weights (exhaustive on dims).
        double[] ausWs = { 0, 600, 5000, 12000, 26000 };
        foreach (var l in AusL) foreach (var m in AusM) foreach (var s in AusS) foreach (var w in ausWs) Emit("AUS", l, m, s, w, "Other");
        double[] usWs = { 0, 0.5, 2, 95 };
        foreach (var cat in new[] { "Apparel", "Other" })
            foreach (var l in UsL) foreach (var m in UsM) foreach (var s in UsS) foreach (var w in usWs) Emit("USA", l, m, s, w, cat);
        // 2) Seeded random sampling biased to boundaries, full weight list.
        for (int i = 0; i < 6000; i++) Emit("AUS", Pick(rnd, AusL, 250), Pick(rnd, AusM, 150), Pick(rnd, AusS, 120), Pick(rnd, AusW, 40000), rnd.Next(2) == 0 ? "Apparel" : "Other");
        for (int i = 0; i < 6000; i++) Emit("USA", Pick(rnd, UsL, 150), Pick(rnd, UsM, 80), Pick(rnd, UsS, 100), Pick(rnd, UsW, 200), rnd.Next(2) == 0 ? "Apparel" : "Other");
        // 3) Edge cases: unknown region, null/other category, huge/negative values.
        foreach (var reg in new[] { "XXX", "", "aus", "usa", "GBR" }) Emit(reg, 10, 10, 10, 10, "Other");
        Emit("USA", 10, 10, 10, 2, null); Emit("AUS", 10, 10, 10, 600, null);
        Emit("USA", 1e9, 1e9, 1e9, 1e9, "Apparel"); Emit("AUS", 1e9, 1e9, 1e9, 1e9, "Other");
        Emit("USA", -5, -5, -5, -5, "Other"); Emit("AUS", -5, -5, -5, -5, "Other");
        sb.Append("\n]\n");
        File.WriteAllText(args[0], sb.ToString());
        Console.WriteLine("cases written: ok");
    }

        static double CalculateFees(string region, double longest, double median, double shortest, double weight, string category)
        {
            double result = 0.0;

            if (region == "AUS")
            {
                if (longest > 105 && median > 60 && shortest > 60)
                {
                    if (weight > 25000)
                    {
                        result = 27.17 + ((weight / 1000) * 1.43);
                    }
                    else if (weight > (20000 - 500))
                    {
                        result = 24.61;
                    }
                    else if (weight > (15000 - 500))
                    {
                        result = 18.09;
                    }
                    else if (weight > (10000 - 500))
                    {
                        result = 16.57;
                    }
                    else if (weight > (5000 - 500))
                    {
                        result = 12.15;
                    }
                    else if (weight > 0)
                    {
                        result = 9.42;
                    }
                }
                else if (longest > 61 && median > 46 && shortest > 46)
                {
                    if (weight > (20000 - 500))
                    {
                        result = 20.45;
                    }
                    else if (weight > (15000 - 500))
                    {
                        result = 17.97;
                    }
                    else if (weight > (10000 - 500))
                    {
                        result = 16.02;
                    }
                    else if (weight > (9000 - 500))
                    {
                        result = 12.73;
                    }
                    else if (weight > (8000 - 500))
                    {
                        result = 12.22;
                    }
                    else if (weight > (7000 - 500))
                    {
                        result = 11.69;
                    }
                    else if (weight > (6000 - 500))
                    {
                        result = 10.67;
                    }
                    else if (weight > (5000 - 500))
                    {
                        result = 10.66;
                    }
                    else if (weight > (4000 - 500))
                    {
                        result = 10.16;
                    }
                    else if (weight > (3000 - 500))
                    {
                        result = 9.64;
                    }
                    else if (weight > (2000 - 500))
                    {
                        result = 9.12;
                    }
                    else if (weight > (1000 - 500))
                    {
                        result = 8.25;
                    }
                    else if (weight > 0)
                    {
                        result = 7.52;
                    }
                }
                else if (longest > 45 && median > 34 && shortest > 26)
                {
                    if (weight > (1750 - 500))
                    {
                        result = 7.97;
                    }
                    else if (weight > (1500 - 500))
                    {
                        result = 7.68;
                    }
                    else if (weight > (1250 - 500))
                    {
                        result = 7.40;
                    }
                    else if (weight > (1000 - 500))
                    {
                        result = 7.21;
                    }
                    else if (weight > 0)
                    {
                        result = 7.11;
                    }
                }
                else if (longest > 33 && median > 23 && shortest > 5)
                {
                    if (weight > (11000 - 125))
                    {
                        result = 13.19;
                    }
                    else if (weight > (10000 - 125))
                    {
                        result = 12.58;
                    }
                    else if (weight > (9000 - 125))
                    {
                        result = 11.87;
                    }
                    else if (weight > (8000 - 125))
                    {
                        result = 11.22;
                    }
                    else if (weight > (7000 - 125))
                    {
                        result = 10.66;
                    }
                    else if (weight > (6000 - 125))
                    {
                        result = 10.22;
                    }
                    else if (weight > (5000 - 125))
                    {
                        result = 9.66;
                    }
                    else if (weight > (4000 - 125))
                    {
                        result = 9.29;
                    }
                    else if (weight > (3000 - 125))
                    {
                        result = 8.75;
                    }
                    else if (weight > (2000 - 125))
                    {
                        result = 8.25;
                    }
                    else if (weight > (1500 - 125))
                    {
                        result = 7.61;
                    }
                    else if (weight > (1000 - 125))
                    {
                        result = 7.16;
                    }
                    else if (weight > (500 - 125))
                    {
                        result = 6.66;
                    }
                    else if (weight > (250 - 125))
                    {
                        result = 4.78;
                    }
                    else if (weight > 0)
                    {
                        result = 3.94;
                    }
                }
                else if (longest > 33 && median > 23 && shortest > 2.5)
                {
                    if (weight > (500 - 25))
                    {
                        result = 6.65;
                    }
                    else if (weight > (250 - 25))
                    {
                        result = 4.78;
                    }
                    else if (weight > 0)
                    {
                        result = 3.94;
                    }
                }
                else if (longest > 20 && median > 15 && shortest > 1)
                {
                    if (weight > (250 - 25))
                    {
                        result = 2.94;
                    }
                    else if (weight > (100 - 25))
                    {
                        result = 2.11;
                    }
                    else if (weight > 0)
                    {
                        result = 2.04;
                    }
                }
                else
                {
                    result = 2.04;
                }
            }
            else if (region == "USA")
            {
                if (category == "Apparel")
                {
                    if (longest > 108 && (longest + median + shortest) > 165)
                    {
                        result = 158.49 + (((weight - 90) < 0 ? 0 : weight - 90) * 0.83);
                    }
                    else if (longest > 60 && longest < 108 && (longest + median + shortest) > 130 && (longest + median + shortest) < 165)
                    {
                        result = 86.71 + (((weight - 90) < 0 ? 0 : weight - 90) * 0.83);
                    }
                    else if (longest > 60 && longest < 108 && (longest + median + shortest) < 130)
                    {
                        result = 13.37 + (((weight - 1) < 0 ? 0 : weight - 1) * 0.46);
                    }
                    else if (longest < 60 && longest > 18 && (longest + median + shortest) < 130)
                    {
                        result = 9.39 + (((weight - 1) < 0 ? 0 : weight - 1) * 0.40);
                    }
                    else if (longest < 18 && longest > 15 && median < 14 && median > 12 && shortest < 8 && shortest > 0.75)
                    {
                        if (weight > 3)
                        {
                            result = 7.01 + (((weight - 3) < 0 ? 0 : weight - 3) * 0.32);
                        }
                        else if (weight > 2)
                        {
                            result = 6.83;
                        }
                        else if (weight > 1)
                        {
                            result = 6.10;
                        }
                        else if (weight > (12.0 / 16.0))
                        {
                            result = 5.32;
                        }
                        else if (weight > (6.0 / 16.0))
                        {
                            result = 4.62;
                        }
                        else
                        {
                            result = 4.43;
                        }
                    }
                    else
                    {
                        if (weight > (12.0 / 16.0))
                        {
                            result = 4.15;
                        }
                        else if (weight > (6.0 / 16.0))
                        {
                            result = 3.60;
                        }
                        else
                        {
                            result = 3.43;
                        }
                    }
                }
                else
                {
                    if (longest > 108 && (longest + median + shortest) > 165)
                    {
                        result = 158.49 + (((weight - 90) < 0 ? 0 : weight - 90) * 0.83);
                    }
                    else if (longest > 60 && longest < 108 && (longest + median + shortest) > 130 && (longest + median + shortest) < 165)
                    {
                        result = 86.71 + (((weight - 90) < 0 ? 0 : weight - 90) * 0.83);
                    }
                    else if (longest > 60 && longest < 108 && (longest + median + shortest) < 130)
                    {
                        result = 13.37 + (((weight - 1) < 0 ? 0 : weight - 1) * 0.46);
                    }
                    else if (longest < 60 && longest > 18 && (longest + median + shortest) < 130)
                    {
                        result = 9.39 + (((weight - 1) < 0 ? 0 : weight - 1) * 0.40);
                    }
                    else if (longest < 18 && longest > 15 && median < 14 && median > 12 && shortest < 8 && shortest > 0.75)
                    {
                        if (weight > 3)
                        {
                            result = 6.44 + (((weight - 3) < 0 ? 0 : weight - 3) * 0.32);
                        }
                        else if (weight > 2)
                        {
                            result = 6.08;
                        }
                        else if (weight > 1)
                        {
                            result = 5.40;
                        }
                        else if (weight > (12.0 / 16.0))
                        {
                            result = 4.75;
                        }
                        else if (weight > (6.0 / 16.0))
                        {
                            result = 3.96;
                        }
                        else
                        {
                            result = 3.72;
                        }
                    }
                    else
                    {
                        if (weight > (12.0 / 16.0))
                        {
                            result = 3.77;
                        }
                        else if (weight > (6.0 / 16.0))
                        {
                            result = 3.22;
                        }
                        else
                        {
                            result = 3.07;
                        }
                    }
                }
            }

            return result;
        }
}
