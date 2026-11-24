using eStore.Refunds.Database.Models;
using Microsoft.EntityFrameworkCore;
namespace Probe {
public class Ctx : DbContext
{
    public virtual DbSet<Persons> Person { get; set; }
    public virtual DbSet<PersonTokens> PersonToken { get; set; }
    public virtual DbSet<AllShipments> Shipments { get; set; }
    public virtual DbSet<AmazonRegions> Regions { get; set; }
    public virtual DbSet<ShipmentItems> ShipmentItem { get; set; }
    public virtual DbSet<ListingItems> ListingItem { get; set; }
    public virtual DbSet<ShipmentAdjustments> ShipmentAdjustment { get; set; }
    public virtual DbSet<ShipmentUploads> ShipmentUpload { get; set; }
    public virtual DbSet<FeeProtector> Fees { get; set; }
    public virtual DbSet<BackendPersons> BackendPerson { get; set; }
    public virtual DbSet<BackendShipmentItems> BackendShipmentItems { get; set; }
    public virtual DbSet<BackendShipments> BackendShipment { get; set; }
    public virtual DbSet<BackendLostInventory> BackendLostInventories { get; set; }
    public virtual DbSet<BackendDamagedInventory> BackendDamagedInventories { get; set; }
    public virtual DbSet<BackendDisposedInventory> BackendDisposedInventories { get; set; }
    public virtual DbSet<BackendMissingInventory> BackendMissingInventories { get; set; }
    public virtual DbSet<BackendUnderpaid> BackendUnderpaids { get; set; }
    public virtual DbSet<BackendFees> BackendFee { get; set; }
    public virtual DbSet<BackendNotifications> BackendNotification { get; set; }
    public virtual DbSet<Notifications> Notification { get; set; }
    public virtual DbSet<PersonCreditCards> CreditCards { get; set; }
    public virtual DbSet<Reports> Report { get; set; }
    public virtual DbSet<Tickets> Ticket { get; set; }
    public virtual DbSet<TicketDetails> TicketDetail { get; set; }
    protected override void OnConfiguring(DbContextOptionsBuilder o) => o.UseSqlServer("Server=localhost;Database=probe;User Id=x;Password=x;TrustServerCertificate=true");
    protected override void OnModelCreating(ModelBuilder m)
    {
        foreach (var t in new[] { typeof(Persons), typeof(PersonTokens), typeof(AllShipments), typeof(AmazonRegions), typeof(ShipmentItems), typeof(ListingItems), typeof(ShipmentAdjustments), typeof(ShipmentUploads), typeof(FeeProtector), typeof(BackendPersons), typeof(BackendShipments), typeof(BackendShipmentItems), typeof(BackendLostInventory), typeof(BackendDamagedInventory), typeof(BackendDisposedInventory), typeof(BackendMissingInventory), typeof(BackendUnderpaid), typeof(BackendFees), typeof(BackendNotifications), typeof(Notifications), typeof(PersonCreditCards), typeof(Reports), typeof(Tickets), typeof(TicketDetails) })
            m.Entity(t).HasKey("Id");
    }
}
}
