using eStore.Refunds.Database.Models;
using eStore.Refunds.Shared;
using Microsoft.EntityFrameworkCore;
using Probe;

void Show(string name, Func<IQueryable> q)
{
    Console.WriteLine("=== " + name);
    try { Console.WriteLine(q().ToQueryString()); }
    catch (Exception e) { Console.WriteLine("!! " + e.GetType().Name + ": " + e.Message.Split('\n')[0]); }
    Console.WriteLine();
}
var context = new Ctx();
Guid personId = Guid.Parse("11111111-1111-1111-1111-111111111111");
string email = "a@b.com";

Show("CheckIfAccountExists", () => context.Person.Where(p => p.Email.ToLower().Equals(email.ToLower())));
Show("PersonsWithoutAnyToken", () => (from p in context.Person
                join pt in context.PersonToken on p.Id equals pt.PersonId into pptable
                from ppt in pptable.DefaultIfEmpty()
                where ppt == null && p.IsActive == true && p.IsClient == 1
                select p));
Show("PersonsWithoutCreditCards", () => (from p in context.Person
                join pt in context.PersonToken on p.Id equals pt.PersonId
                join cc in context.CreditCards on p.Id equals cc.PersonId
                where p.IsActive == true && pt.IsActive == true && string.IsNullOrWhiteSpace(cc.Last4Digits) == true
                select p));
Show("GetAllTokensWithoutError", () => (from token in context.PersonToken
                join person in context.Person on token.PersonId equals person.Id
                where token.IsActive && !token.IsInError &&
                      (EF.Functions.DateDiffDay(token.CreatedOn, DateTime.Now) >= 2 || EF.Functions.DateDiffDay(token.CreatedOn, DateTime.Now) <= -2) &&
                      person.IsClient == 1
                orderby token.CreatedOn descending
                select token));
Show("GetAllErrorTokensForEmail", () => (from pt in context.PersonToken
                join p in context.Person on pt.PersonId equals p.Id
                where pt.IsActive && pt.IsInError && (DateTime.Now.Subtract(pt.CreatedOn).Days >= 2 || DateTime.Now.Subtract(pt.CreatedOn).Days <= -2)
                orderby pt.CreatedOn descending
                select new PersonTokenWithPersonName { Id = pt.Id, PersonId = pt.PersonId, Region = pt.Region, RefreshToken = pt.RefreshToken, LastAccessToken = pt.LastAccessToken, IsInError = pt.IsInError, SellerPartnerId = pt.SellerPartnerId, SellerName = pt.SellerName, IsActive = pt.IsActive, CreatedBy = pt.CreatedBy, CreatedOn = pt.CreatedOn, ModifiedBy = pt.ModifiedBy, ModifiedOn = pt.ModifiedOn, PersonName = p.Name }));
Show("GetNewClientTokens", () => (from token in context.PersonToken
                join person in context.Person on token.PersonId equals person.Id
                where token.IsActive && !token.IsInError &&
                      (EF.Functions.DateDiffDay(token.CreatedOn, DateTime.Now) <= 1 && EF.Functions.DateDiffDay(token.CreatedOn, DateTime.Now) >= -1) && person.IsClient == 1
                orderby token.CreatedOn descending
                select token));
Show("GetNullSellerPartnerId", () => (from p in context.Person
                join pt in context.PersonToken on p.Id equals pt.PersonId into joined
                from pt in joined.DefaultIfEmpty()
                where pt == null || pt.SellerPartnerId == null
                orderby p.CreatedOn descending
                select new NoSellerPartnerPersonViewModel { SellerPartnerId = pt.SellerPartnerId, SellerName = pt.SellerName, Name = p.Name, Email = p.Email, CreatedOn = p.CreatedOn }));
Show("UpsertShipments existing", () => context.Shipments.Where(s => s.PersonId == personId && s.Region == "USA").Select(s => s.ShipmentId));
Show("AllShipments grid", () => (from a in context.Shipments
                join i in context.ShipmentItem on new { p1 = a.ShipmentId, p2 = a.PersonId } equals new { p1 = i.ShipmentId, p2 = i.PersonId } into item
                from m in item.DefaultIfEmpty()
                join j in context.ShipmentAdjustment on new { p1 = m.Id, p2 = m.PersonId } equals new { p1 = j.ShipmentItemId, p2 = j.PersonId } into adjust
                from aj in adjust.DefaultIfEmpty()
                join bs in context.BackendShipment on new { p1 = a.ShipmentId, p2 = a.PersonId } equals new { p1 = bs.ShipmentId, p2 = bs.PersonId } into backend
                from bg in backend.DefaultIfEmpty()
                where a.PersonId == personId
                group new { a, m, aj, bg } by new { a.ShipmentId, a.PersonTokenId } into mainGroup
                select new AllShipmentGridViewModel()
                {
                    AllShipmentId = mainGroup.Select(g => g.a.Id).Max(),
                    Region = mainGroup.Select(g => g.a.Region).Max() ?? string.Empty,
                    PersonTokenId = mainGroup.Key.PersonTokenId,
                    ShipmentId = mainGroup.Key.ShipmentId,
                    ShipmentName = mainGroup.Select(g => g.a.ShipmentName).Max() ?? string.Empty,
                    From = mainGroup.Select(g => g.a.FromAddressCity + ", " + g.a.FromAddressState).Max() ?? string.Empty,
                    To = mainGroup.Select(g => g.a.DestinationCentreId).Max() ?? string.Empty,
                    CaseStatus = mainGroup.Select(g => g.bg.CaseStatus ?? "N/A").Max() ?? string.Empty,
                    HighlightColor = mainGroup.Select(g => g.a.HighlightColor).Max(),
                    ShippedQuantity = mainGroup.Sum(g => g.aj == null ? (g.m == null ? 0 : g.m.QuantityShipped) : g.aj.AdjustedShipped),
                    ReceivedQuantity = mainGroup.Sum(g => g.aj == null ? (g.m == null ? 0 : g.m.QuantityReceived) : g.aj.AdjustedReceived),
                    DiscrepancyQuantity = (mainGroup.Select(g => g.a.ShipmentStatus).Max() == "CLOSED" ?
                                               (mainGroup.Sum(g => g.aj == null ? (g.m == null ? 0 : g.m.QuantityShipped) : g.aj.AdjustedShipped)
                                               - mainGroup.Sum(g => g.aj == null ? (g.m == null ? 0 : g.m.QuantityReceived) : g.aj.AdjustedReceived)) : -1)
                }));
Show("Notification grid", () => (from n in context.Notification
                join b in context.BackendPerson on n.BackendPersonId equals b.Id
                where n.PersonId == personId && n.IsDismissed == false && n.IsActive == true
                select new NotificationGridViewModel() { Id = n.Id, PersonId = n.PersonId, BackendPersonId = n.BackendPersonId ?? Guid.Empty, PersonTokenId = n.PersonTokenId, Region = n.Region, BackendPersonName = b.Name, NotificationId = n.NotificationId ?? string.Empty, NotificattionMessage = n.NotificationMessage ?? string.Empty, NotificationDate = n.NotificationDate, IsDismissed = n.IsDismissed, HighlightColor = n.HighlightColor }));
Show("TicketDetails edit", () => (from td in context.TicketDetail
                join user in context.Person on td.PersonId equals user.Id into userGroup
                from ur in userGroup.DefaultIfEmpty()
                join admin in context.BackendPerson on td.BackendPersonId equals admin.Id into adminGroup
                from ad in adminGroup.DefaultIfEmpty()
                where td.TicketId == personId && td.IsActive == true
                orderby td.CreatedOn
                select new EditTicketDetailsViewModel() { TicketDetailsId = td.Id, MessageFrom = td.PersonId == null ? ad.Name : ur.Name, MessageTime = td.CreatedOn, Message = td.TicketConversation ?? string.Empty, IsAttchment = td.Attachment.Length > 0, IsUser = td.PersonId != null, FileName = td.FileName ?? string.Empty }));

// ---- BackendShipmentDatabase.ProcessBackendShipmentsOnImport (query 1 and query 2)
var tokenPersonId = personId; var tokenId = Guid.Parse("22222222-2222-2222-2222-222222222222");
var uniqueList = new List<string> { "FBA1", "FBA2" };
Show("ProcessBackendShipmentsOnImport q1", () => (from ship in context.Shipments
                join item in context.ShipmentItem on ship.ShipmentId equals item.ShipmentId
                join adjust in context.ShipmentAdjustment on item.Id equals adjust.ShipmentItemId into adj
                from aj in adj.DefaultIfEmpty()
                where ship.PersonId == tokenPersonId && ship.PersonTokenId == tokenId
                         && ((aj != null && aj.AdjustedShipped > aj.AdjustedReceived)
                             || (aj == null && item.QuantityShipped > item.QuantityReceived))
                select new BackendShipmentProcessViewModel()
                {
                    ShipmentId = ship.ShipmentId,
                    ShipmentName = ship.ShipmentName,
                    SKU = item.SellerSKU ?? string.Empty,
                    FnSKU = item.FulfillmentNetworkSKU ?? string.Empty,
                    QuantityShipped = (aj == null ? item.QuantityShipped : aj.AdjustedShipped),
                    QuantityReceived = (aj == null ? item.QuantityReceived : aj.AdjustedReceived)
                }));
Show("ProcessBackendShipmentsOnImport q2", () => (from ship in context.Shipments
                join item in context.ShipmentItem on ship.ShipmentId equals item.ShipmentId
                join adjust in context.ShipmentAdjustment on item.Id equals adjust.ShipmentItemId into adj
                from aj in adj.DefaultIfEmpty()
                where ship.PersonId == tokenPersonId && ship.PersonTokenId == tokenId
                           && uniqueList.Contains(ship.ShipmentId) == true
                select new BackendShipmentProcessViewModel()
                {
                    ShipmentId = ship.ShipmentId,
                    ShipmentName = ship.ShipmentName,
                    SKU = item.SellerSKU ?? string.Empty,
                    FnSKU = item.FulfillmentNetworkSKU ?? string.Empty,
                    QuantityShipped = (aj == null ? item.QuantityShipped : aj.AdjustedShipped),
                    QuantityReceived = (aj == null ? item.QuantityReceived : aj.AdjustedReceived)
                }));

// ---- ListingItemsDatabase.GetGridDetailViewModel
string shipmentIdArg = "FBA1";
Show("ListingItems GetGridDetailViewModel", () => (from s in context.Shipments
                 join i in context.ShipmentItem on s.ShipmentId equals i.ShipmentId
                 join l in context.ListingItem on new { p1 = i.FulfillmentNetworkSKU, p2 = i.ShipmentId, p3 = i.PersonId, p4 = i.IsActive }
                                    equals new { p1 = l.FnSKU, p2 = l.ShipmentId, p3 = l.PersonId, p4 = l.IsActive } into liGroup
                 from li in liGroup.DefaultIfEmpty()
                 join a in context.ShipmentAdjustment on i.Id equals a.ShipmentItemId into leftJoin
                 from al in leftJoin.DefaultIfEmpty()
                 where s.PersonId == personId && i.PersonId == personId
                    && s.IsActive == true && i.IsActive == true
                    && s.ShipmentId == shipmentIdArg
                    && i.ShipmentId == shipmentIdArg
                 select new AllShipmentDetailViewModel()
                 {
                     ShipmentItemId = i.Id,
                     Title = li == null ? "--Title not found--" : li.ItemName,
                     ASIN = li == null ? string.Empty : li.ASIN,
                     FnSKU = (i == null ? string.Empty : i.FulfillmentNetworkSKU) ?? string.Empty,
                     ImageDataUrl = li == null ? string.Empty : (li.Base64ImageUrl ?? string.Empty),
                     ImageWidth = li == null ? 0 : li.ImageWidth,
                     ImageHeight = li == null ? 0 : li.ImageHeight,
                     QuantityReceived = i.QuantityReceived,
                     QuantityShipped = i.QuantityShipped,
                     Discrepancy = i.QuantityShipped - i.QuantityReceived,
                     AdjustedShipped = al.AdjustedShipped,
                     AdjustedReceived = al.AdjustedReceived,
                     AdjustedDiscrepancy = (al.AdjustedShipped - al.AdjustedReceived)
                 }));

// ---- FeeProtectorDatabase
Show("FeeProtector grid (joined rows)", () => (from fe in context.Fees
                join l in context.ListingItem on new { fe.FnSKU, fe.ASIN, fe.PersonId, fe.IsActive } equals new { l.FnSKU, l.ASIN, l.PersonId, l.IsActive } into leftGroup
                from lg in leftGroup.DefaultIfEmpty()
                where fe.PersonId == personId && fe.IsActive == true
                select new { fees = fe, listing = lg }));
Show("FeeProtector download template (joined rows)", () => (from fe in context.Fees
                join l in context.ListingItem on new { fe.SKU, fe.FnSKU, fe.ASIN } equals new { l.SKU, l.FnSKU, l.ASIN }
                where l.PersonId == personId && fe.PersonId == personId
                         && l.IsActive == true && fe.IsActive == true
                select new { fees = fe, listing = l }));

// ---- ReportsDatabase
Show("Reports GetGridViewModel", () => (from r in context.Report
                join t in context.PersonToken on r.PersonTokenId equals t.Id
                where r.IsActive == true && r.PersonId == personId
                select new
                {
                    Id = r.Id, Region = r.Region, ReportName = r.ReportName,
                    Department = t.SellerName + " (" + t.SellerPartnerId + ")" ?? "(" + t.SellerPartnerId + ")",
                    StartDate = r.StartDate, EndDate = r.EndDate, TotalReimbursedAmount = r.TotalReimbursedAmount, TotalInventoryReimbursed = r.TotalInventoryReimbursed,
                    CreatedOn = r.CreatedOn, ReportLink = r.ReportData
                }));
Show("Reports case-id UNION", () => (from ship in context.BackendShipment where ship.IsActive == true && ship.PersonTokenId == tokenId select ship.CaseId)
                .Union(from lost in context.BackendLostInventories where lost.IsActive == true && lost.PersonTokenId == tokenId select lost.CaseId)
                .Union(from fees in context.BackendFee where fees.IsActive == true && fees.PersonTokenId == tokenId select fees.CaseId));
Show("Cases grid (shipments part)", () => (from s in context.BackendShipment
                where s.PersonId == personId && s.IsActive == true && string.IsNullOrWhiteSpace(s.CaseId) == false
                select new CasesGridViewModel() { Id = s.Id, Region = s.Region, PersonTokenId = s.PersonTokenId, CaseUrlDomain = string.Empty, CaseId = s.CaseId ?? string.Empty, CaseType = 1, CaseSource = "Inbound Missing", Discrepancy = s.DiscrepancyQuantity ?? 0.0, Expected = s.ExpectedAmount ?? 0.0, Reimbursed = s.ReimbursedAmount ?? 0.0, CaseStatus = s.CaseStatus ?? string.Empty, LastUpdated = s.CaseLastSavedOn }));
var dStart = new DateTime(2026, 1, 1); var dEnd = new DateTime(2026, 3, 31); int mm = 2, yy = 2026;
Show("Dashboard: expected shipments (merchant)", () => (from s in context.BackendShipment where s.PersonId == personId && s.IsActive == true && s.PersonTokenId == tokenId && s.CreatedOn >= dStart && s.CreatedOn <= dEnd select s.ExpectedAmount));
Show("Dashboard: open cases (merchant) via Where", () => (from s in context.BackendShipment where s.PersonId == personId && s.IsActive == true && s.CaseStatus == "Open" && s.PersonTokenId == tokenId && s.CaseLastSavedOn != null && s.CaseLastSavedOn >= dStart && s.CaseLastSavedOn <= dEnd select 1));
Show("Dashboard: total cases via Where", () => (from s in context.BackendShipment where s.PersonId == personId && s.IsActive == true && string.IsNullOrWhiteSpace(s.CaseId) == false && s.PersonTokenId == tokenId && s.CaseLastSavedOn != null && s.CaseLastSavedOn >= dStart && s.CaseLastSavedOn <= dEnd select 1));
Show("Dashboard: month reimbursed via Where", () => (from s in context.BackendShipment where s.PersonId == personId && s.IsActive == true && s.CaseLastSavedOn != null && s.CaseLastSavedOn.Value.Month == mm && s.CaseLastSavedOn.Value.Year == yy && s.PersonTokenId == tokenId select s.ReimbursedAmount ?? 0.0));
