@isTest
private class EquipmentAllocationHandlerTest {

    // ------------------------------------------------------------------
    // TEST DATA HELPERS
    // IMPORTANT: If Booking_Equipment__c has a required field or a
    // Master-Detail/required Lookup (for example Booking__c), create that
    // parent record in createBookingEquipment() and set it on the record.
    // ------------------------------------------------------------------

    private static Equipment__c createEquipment(String name, String status) {
        Equipment__c eq = new Equipment__c(
            Name = name,
            Category__c = 'Laptop',
            Condition__c = 'Good',
            Status__c = status,
            Location__c = 'Dubai Office',
            Serial_Number__c = 'SN-' + name,
            Purchase_Cost__c = 3500,
            Purchase_Date__c = Date.today().addMonths(-6)
        );
        insert eq;
        return eq;
    }

    // One parent Booking is created once per test method and reused.
    private static Booking__c testBooking;

    private static Booking__c getBooking() {
        if (testBooking == null) {
            testBooking = new Booking__c(
                Name = 'Test Booking'
            );
            insert testBooking;
        }
        return testBooking;
    }

    private static Booking_Equipment__c createBookingEquipment(Id equipmentId, String status) {
        Booking_Equipment__c be = new Booking_Equipment__c(
            Booking__c = getBooking().Id,
            Equipment__c = equipmentId,
            Status__c = status
        );
        insert be;
        return be;
    }

    private static List<EquipmentAllocationHandler.Request> buildRequests(List<Id> bookingEquipmentIds) {
        List<EquipmentAllocationHandler.Request> requests = new List<EquipmentAllocationHandler.Request>();
        for (Id beId : bookingEquipmentIds) {
            EquipmentAllocationHandler.Request req = new EquipmentAllocationHandler.Request();
            req.bookingEquipmentId = beId;
            requests.add(req);
        }
        return requests;
    }

    private static String getEquipmentStatus(Id equipmentId) {
        return [SELECT Status__c FROM Equipment__c WHERE Id = :equipmentId].Status__c;
    }

    // ------------------------------------------------------------------
    // GUARD CLAUSES
    // ------------------------------------------------------------------

    @isTest
    static void testNullRequests() {
        Test.startTest();
        EquipmentAllocationHandler.updateEquipmentStatus(null);
        Test.stopTest();

        System.assertEquals(0, [SELECT COUNT() FROM Equipment__c], 'Nothing should be created or changed');
    }

    @isTest
    static void testEmptyRequests() {
        Test.startTest();
        EquipmentAllocationHandler.updateEquipmentStatus(new List<EquipmentAllocationHandler.Request>());
        Test.stopTest();

        System.assertEquals(0, [SELECT COUNT() FROM Equipment__c], 'Nothing should be created or changed');
    }

    @isTest
    static void testRequestWithNullId() {
        Equipment__c eq = createEquipment('Laptop Null Id', 'Available');

        EquipmentAllocationHandler.Request req = new EquipmentAllocationHandler.Request();
        req.bookingEquipmentId = null;

        List<EquipmentAllocationHandler.Request> requests = new List<EquipmentAllocationHandler.Request>();
        requests.add(null);
        requests.add(req);

        Test.startTest();
        EquipmentAllocationHandler.updateEquipmentStatus(requests);
        Test.stopTest();

        System.assertEquals('Available', getEquipmentStatus(eq.Id), 'Status must not change');
    }

    @isTest
static void testRequestWithUnknownId() {
    Equipment__c eq = createEquipment('Laptop Unknown Id', 'Available');
    // 'Returned' does not trigger any allocation automation on insert
    Booking_Equipment__c be = createBookingEquipment(eq.Id, 'Returned');
    delete be;

    // Capture status right before calling the handler
    String statusBefore = getEquipmentStatus(eq.Id);

    Test.startTest();
    EquipmentAllocationHandler.updateEquipmentStatus(buildRequests(new List<Id>{ be.Id }));
    Test.stopTest();

    System.assertEquals(statusBefore, getEquipmentStatus(eq.Id), 'Status must not change for a deleted record');
}

    // ------------------------------------------------------------------
    // RESERVED / IN USE
    // ------------------------------------------------------------------

    @isTest
    static void testApprovedSetsReserved() {
        Equipment__c eq = createEquipment('Laptop Approved', 'Available');
        Booking_Equipment__c be = createBookingEquipment(eq.Id, 'Approved');

        Test.startTest();
        EquipmentAllocationHandler.updateEquipmentStatus(buildRequests(new List<Id>{ be.Id }));
        Test.stopTest();

        System.assertEquals('Reserved', getEquipmentStatus(eq.Id));
    }

    @isTest
    static void testAssignedSetsReserved() {
        Equipment__c eq = createEquipment('Laptop Assigned', 'Available');
        Booking_Equipment__c be = createBookingEquipment(eq.Id, 'Assigned');

        Test.startTest();
        EquipmentAllocationHandler.updateEquipmentStatus(buildRequests(new List<Id>{ be.Id }));
        Test.stopTest();

        System.assertEquals('Reserved', getEquipmentStatus(eq.Id));
    }

    @isTest
    static void testInUseSetsInUse() {
        Equipment__c eq = createEquipment('Laptop In Use', 'Reserved');
        Booking_Equipment__c be = createBookingEquipment(eq.Id, 'In Use');

        Test.startTest();
        EquipmentAllocationHandler.updateEquipmentStatus(buildRequests(new List<Id>{ be.Id }));
        Test.stopTest();

        System.assertEquals('In Use', getEquipmentStatus(eq.Id));
    }

    @isTest
    static void testInUseTakesPriorityOverReserved() {
        Equipment__c eq = createEquipment('Laptop Priority', 'Available');
        Booking_Equipment__c approved = createBookingEquipment(eq.Id, 'Approved');
        Booking_Equipment__c inUse = createBookingEquipment(eq.Id, 'In Use');

        Test.startTest();
        EquipmentAllocationHandler.updateEquipmentStatus(buildRequests(new List<Id>{ approved.Id, inUse.Id }));
        Test.stopTest();

        System.assertEquals('In Use', getEquipmentStatus(eq.Id), 'In Use must win over Reserved');
    }

    // ------------------------------------------------------------------
    // DAMAGED
    // ------------------------------------------------------------------

    @isTest
    static void testDamagedSetsDamaged() {
        Equipment__c eq = createEquipment('Laptop Damaged', 'In Use');
        Booking_Equipment__c be = createBookingEquipment(eq.Id, 'Damaged');

        Test.startTest();
        EquipmentAllocationHandler.updateEquipmentStatus(buildRequests(new List<Id>{ be.Id }));
        Test.stopTest();

        System.assertEquals('Damaged', getEquipmentStatus(eq.Id));
    }

    @isTest
    static void testDamagedTakesPriorityOverInUse() {
        Equipment__c eq = createEquipment('Laptop Damaged Priority', 'In Use');
        Booking_Equipment__c damaged = createBookingEquipment(eq.Id, 'Damaged');
        Booking_Equipment__c inUse = createBookingEquipment(eq.Id, 'In Use');

        Test.startTest();
        EquipmentAllocationHandler.updateEquipmentStatus(buildRequests(new List<Id>{ damaged.Id, inUse.Id }));
        Test.stopTest();

        System.assertEquals('Damaged', getEquipmentStatus(eq.Id), 'Damaged must win over In Use');
    }

    // ------------------------------------------------------------------
    // RELEASE TO AVAILABLE
    // ------------------------------------------------------------------

    @isTest
    static void testReservedReleasedToAvailable() {
        Equipment__c eq = createEquipment('Laptop Release Reserved', 'Reserved');
        // 'Returned' is a valid Booking_Equipment__c status that is not an active allocation.
        Booking_Equipment__c be = createBookingEquipment(eq.Id, 'Returned');

        Test.startTest();
        EquipmentAllocationHandler.updateEquipmentStatus(buildRequests(new List<Id>{ be.Id }));
        Test.stopTest();

        System.assertEquals('Available', getEquipmentStatus(eq.Id));
    }

    @isTest
    static void testInUseReleasedToAvailable() {
        Equipment__c eq = createEquipment('Laptop Release In Use', 'In Use');
        Booking_Equipment__c be = createBookingEquipment(eq.Id, 'Returned');

        Test.startTest();
        EquipmentAllocationHandler.updateEquipmentStatus(buildRequests(new List<Id>{ be.Id }));
        Test.stopTest();

        System.assertEquals('Available', getEquipmentStatus(eq.Id));
    }

    @isTest
    static void testAvailableStaysAvailableNoUpdate() {
        Equipment__c eq = createEquipment('Laptop Stay Available', 'Available');
        Booking_Equipment__c be = createBookingEquipment(eq.Id, 'Returned');

        Test.startTest();
        EquipmentAllocationHandler.updateEquipmentStatus(buildRequests(new List<Id>{ be.Id }));
        Test.stopTest();

        System.assertEquals('Available', getEquipmentStatus(eq.Id));
    }

    // ------------------------------------------------------------------
    // PRESERVED STATUSES
    // ------------------------------------------------------------------

    @isTest
    static void testUnderMaintenancePreserved() {
        Equipment__c eq = createEquipment('Laptop Maintenance', 'Under Maintenance');
        Booking_Equipment__c be = createBookingEquipment(eq.Id, 'Returned');

        Test.startTest();
        EquipmentAllocationHandler.updateEquipmentStatus(buildRequests(new List<Id>{ be.Id }));
        Test.stopTest();

        System.assertEquals('Under Maintenance', getEquipmentStatus(eq.Id));
    }

    @isTest
    static void testRetiredPreserved() {
        Equipment__c eq = createEquipment('Laptop Retired', 'Retired');
        Booking_Equipment__c be = createBookingEquipment(eq.Id, 'Returned');

        Test.startTest();
        EquipmentAllocationHandler.updateEquipmentStatus(buildRequests(new List<Id>{ be.Id }));
        Test.stopTest();

        System.assertEquals('Retired', getEquipmentStatus(eq.Id));
    }

    @isTest
    static void testDamagedEquipmentPreservedWhenNoActiveAllocation() {
        Equipment__c eq = createEquipment('Laptop Already Damaged', 'Damaged');
        Booking_Equipment__c be = createBookingEquipment(eq.Id, 'Returned');

        Test.startTest();
        EquipmentAllocationHandler.updateEquipmentStatus(buildRequests(new List<Id>{ be.Id }));
        Test.stopTest();

        System.assertEquals('Damaged', getEquipmentStatus(eq.Id));
    }

    // ------------------------------------------------------------------
    // MULTIPLE EQUIPMENT IN ONE CALL + BULK
    // ------------------------------------------------------------------

    @isTest
    static void testMultipleEquipmentInOneCall() {
        Equipment__c eq1 = createEquipment('Multi 1', 'Available');
        Equipment__c eq2 = createEquipment('Multi 2', 'Available');
        Equipment__c eq3 = createEquipment('Multi 3', 'In Use');

        Booking_Equipment__c be1 = createBookingEquipment(eq1.Id, 'Approved');
        Booking_Equipment__c be2 = createBookingEquipment(eq2.Id, 'In Use');
        Booking_Equipment__c be3 = createBookingEquipment(eq3.Id, 'Returned');

        Test.startTest();
        EquipmentAllocationHandler.updateEquipmentStatus(buildRequests(new List<Id>{ be1.Id, be2.Id, be3.Id }));
        Test.stopTest();

        System.assertEquals('Reserved', getEquipmentStatus(eq1.Id));
        System.assertEquals('In Use', getEquipmentStatus(eq2.Id));
        System.assertEquals('Available', getEquipmentStatus(eq3.Id));
    }

    @isTest
    static void testBulk200Records() {
        List<Equipment__c> equipmentList = new List<Equipment__c>();
        for (Integer i = 0; i < 200; i++) {
            equipmentList.add(new Equipment__c(
                Name = 'Bulk Equipment ' + i,
                Category__c = 'Laptop',
                Condition__c = 'Good',
                Status__c = 'Available'
            ));
        }
        insert equipmentList;

        List<Booking_Equipment__c> beList = new List<Booking_Equipment__c>();
        for (Equipment__c eq : equipmentList) {
            beList.add(new Booking_Equipment__c(
                Booking__c = getBooking().Id,
                Equipment__c = eq.Id,
                Status__c = 'Approved'
            ));
        }
        insert beList;

        List<Id> beIds = new List<Id>();
        for (Booking_Equipment__c be : beList) {
            beIds.add(be.Id);
        }

        Test.startTest();
        EquipmentAllocationHandler.updateEquipmentStatus(buildRequests(beIds));
        Test.stopTest();

        System.assertEquals(
            200,
            [SELECT COUNT() FROM Equipment__c WHERE Status__c = 'Reserved'],
            'All 200 equipment records should be Reserved'
        );
    }
}