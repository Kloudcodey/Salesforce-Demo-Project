public with sharing class EquipmentAllocationHandler {
  public class Request {
    @InvocableVariable(label='Booking Equipment Record ID' required=true)
    public Id bookingEquipmentId;
  }

  @InvocableMethod(
    label='Update Equipment Availability'
    description='Updates Equipment status based on Booking Equipment allocation status.'
  )
  public static void updateEquipmentStatus(List<Request> requests) {
    if (requests == null || requests.isEmpty()) {
      return;
    }

    Set<Id> bookingEquipmentIds = new Set<Id>();

    for (Request req : requests) {
      if (req != null && req.bookingEquipmentId != null) {
        bookingEquipmentIds.add(req.bookingEquipmentId);
      }
    }

    if (bookingEquipmentIds.isEmpty()) {
      return;
    }

    // Get the Booking Equipment records
    List<Booking_Equipment__c> bookingEquipmentRecords = [
      SELECT Id, Equipment__c, Status__c
      FROM Booking_Equipment__c
      WHERE Id IN :bookingEquipmentIds
    ];

    Set<Id> equipmentIds = new Set<Id>();
    Set<Id> damagedEquipmentIds = new Set<Id>();

    for (Booking_Equipment__c record : bookingEquipmentRecords) {
      if (record.Equipment__c == null) {
        continue;
      }

      equipmentIds.add(record.Equipment__c);

      if (record.Status__c == 'Damaged') {
        damagedEquipmentIds.add(record.Equipment__c);
      }
    }

    if (equipmentIds.isEmpty()) {
      return;
    }

    // Find all currently active allocations
    List<Booking_Equipment__c> activeAllocations = [
      SELECT Id, Equipment__c, Status__c
      FROM Booking_Equipment__c
      WHERE
        Equipment__c IN :equipmentIds
        AND Status__c IN ('Approved', 'Assigned', 'In Use')
    ];

    Set<Id> reservedEquipmentIds = new Set<Id>();
    Set<Id> inUseEquipmentIds = new Set<Id>();

    for (Booking_Equipment__c allocation : activeAllocations) {
      if (allocation.Status__c == 'In Use') {
        inUseEquipmentIds.add(allocation.Equipment__c);
      } else {
        reservedEquipmentIds.add(allocation.Equipment__c);
      }
    }

    // Get Equipment records
    List<Equipment__c> equipmentRecords = [
      SELECT Id, Status__c
      FROM Equipment__c
      WHERE Id IN :equipmentIds
    ];

    List<Equipment__c> equipmentToUpdate = new List<Equipment__c>();

    for (Equipment__c equipment : equipmentRecords) {
      String newStatus = equipment.Status__c;

      // Damaged equipment takes priority
      if (damagedEquipmentIds.contains(equipment.Id)) {
        newStatus = 'Damaged';
      }
      // Equipment currently being used
      else if (inUseEquipmentIds.contains(equipment.Id)) {
        newStatus = 'In Use';
      }
      // Equipment reserved for a booking
      else if (reservedEquipmentIds.contains(equipment.Id)) {
        newStatus = 'Reserved';
      }
      // Release equipment when no active allocation exists
      else if (
        equipment.Status__c == 'Reserved' ||
        equipment.Status__c == 'In Use'
      ) {
        newStatus = 'Available';
      }

      // Preserve other statuses such as
      // Under Maintenance, Damaged and Retired
      // Under Maintenance, Damaged and Retired
      // Under Maintenance, Damaged and Retired
      // Under Maintenance, Damaged and Retired
      // Under Maintenance, Damaged and Retired

      if (newStatus != equipment.Status__c) {
        equipment.Status__c = newStatus;
        equipmentToUpdate.add(equipment);
      }
    }

    if (!equipmentToUpdate.isEmpty()) {
      update equipmentToUpdate;
    }
  }
}
