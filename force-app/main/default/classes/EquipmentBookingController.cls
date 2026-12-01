public with sharing class EquipmentBookingController {

    private static final Set<String> ACTIVE_STATUSES = new Set<String>{ 'Requested', 'Approved' };

    @AuraEnabled(cacheable=true)
    public static List<Booking__c> getMyBookings() {
        return [
            SELECT Id, Name, Equipment__r.Name, Start_Date__c, End_Date__c, Status__c
            FROM Booking__c
            WHERE OwnerId = :UserInfo.getUserId()
            WITH USER_MODE
            ORDER BY Start_Date__c DESC
            LIMIT 50
        ];
    }

    @AuraEnabled
    public static List<Equipment__c> getAvailableEquipment(
        String category, Datetime startDt, Datetime endDt
    ) {
        validateRange(startDt, endDt);

        // Equipment already booked in an overlapping window.
        // SYSTEM_MODE: must see everyone's bookings to detect conflicts.
        Set<Id> busyIds = new Set<Id>();
        for (Booking__c b : [
            SELECT Equipment__c
            FROM Booking__c
            WHERE Status__c IN :ACTIVE_STATUSES
              AND Start_Date__c < :endDt
              AND End_Date__c > :startDt
            WITH SYSTEM_MODE
        ]) {
            busyIds.add(b.Equipment__c);
        }

        String soql = 'SELECT Id, Name, Category__c, Location__c FROM Equipment__c '
                    + 'WHERE Status__c = \'Available\' AND Id NOT IN :busyIds';
        if (String.isNotBlank(category)) {
            soql += ' AND Category__c = :category';
        }
        soql += ' WITH USER_MODE ORDER BY Name LIMIT 100';
        return Database.query(soql);
    }

    @AuraEnabled
    public static Id createBooking(
        Id equipmentId, Datetime startDt, Datetime endDt, String purpose
    ) {
        if (equipmentId == null) {
            throw err('Please select equipment.');
        }
        validateRange(startDt, endDt);

        // Lock the equipment row so two users can't book the same slot at once
        List<Equipment__c> eq = [
            SELECT Id, Status__c FROM Equipment__c
            WHERE Id = :equipmentId FOR UPDATE
        ];
        if (eq.isEmpty() || eq[0].Status__c != 'Available') {
            throw err('This equipment is not available.');
        }

        // SYSTEM_MODE: with a Private sharing model the user cannot see other
        // people's bookings, but the conflict check must count all of them.
        Integer conflicts = [
            SELECT COUNT() FROM Booking__c
            WHERE Equipment__c = :equipmentId
              AND Status__c IN :ACTIVE_STATUSES
              AND Start_Date__c < :endDt
              AND End_Date__c > :startDt
            WITH SYSTEM_MODE
        ];
        if (conflicts > 0) {
            throw err('That equipment was just booked for these dates.');
        }

        Booking__c booking = new Booking__c(
            Equipment__c = equipmentId,
            Start_Date__c = startDt,
            End_Date__c = endDt,
            Purpose__c = purpose,
            Status__c = 'Requested'
        );
        try {
            insert as user booking;
        } catch (DmlException e) {
            throw err(e.getDmlMessage(0));
        }
        return booking.Id;
    }

    private static void validateRange(Datetime startDt, Datetime endDt) {
        if (startDt == null || endDt == null) {
            throw err('Start and end date/time are required.');
        }
        if (endDt <= startDt) {
            throw err('End must be after start.');
        }
        if (startDt < Datetime.now()) {
            throw err('Start cannot be in the past.');
        }
    }

    // Without setMessage, getMessage() returns "Script-thrown exception" and the
    // LWC toast (e.body.message) would not show the real reason.
    private static AuraHandledException err(String message) {
        AuraHandledException e = new AuraHandledException(message);
        e.setMessage(message);
        return e;
    }
}