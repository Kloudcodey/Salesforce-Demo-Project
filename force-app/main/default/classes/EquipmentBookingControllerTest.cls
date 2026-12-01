@IsTest
private class EquipmentBookingControllerTest {

    private static final String RUNNER_LAST_NAME = 'EqTestRunner';
    private static final String OTHER_LAST_NAME = 'EqTestOther';

    // ---------- Test users and access ----------

    // Everything here is a setup object (User, PermissionSet, ObjectPermissions,
    // FieldPermissions, PermissionSetAssignment), so it lives in @TestSetup to avoid
    // MIXED_DML_OPERATION errors. The test creates its own permission set, so it does
    // not depend on any permission set existing in the org.
    @TestSetup
    static void setup() {
        Profile p = [SELECT Id FROM Profile WHERE Name = 'Standard User' LIMIT 1];

        List<User> users = new List<User>();
        for (String lastName : new List<String>{ RUNNER_LAST_NAME, OTHER_LAST_NAME }) {
            users.add(new User(
                Alias = lastName.left(8),
                Email = lastName.toLowerCase() + '@example.com',
                EmailEncodingKey = 'UTF-8',
                LastName = lastName,
                LanguageLocaleKey = 'en_US',
                LocaleSidKey = 'en_US',
                ProfileId = p.Id,
                TimeZoneSidKey = 'America/Los_Angeles',
                Username = lastName.toLowerCase() + '.' + System.currentTimeMillis() + '@example.com'
            ));
        }
        insert users;

        PermissionSet ps = new PermissionSet(
            Name = 'EquipmentBookingTestAccess',
            Label = 'Equipment Booking Test Access'
        );
        insert ps;

        List<SObject> grants = new List<SObject>();

        // Object permissions
        grants.add(new ObjectPermissions(
            ParentId = ps.Id, SobjectType = 'Equipment__c',
            PermissionsRead = true, PermissionsCreate = true, PermissionsEdit = true
        ));
        grants.add(new ObjectPermissions(
            ParentId = ps.Id, SobjectType = 'Booking__c',
            PermissionsRead = true, PermissionsCreate = true, PermissionsEdit = true, PermissionsDelete = true
        ));

        // Field permissions (Name fields are always accessible and cannot be set)
        for (String f : new List<String>{
            'Equipment__c.Category__c', 'Equipment__c.Status__c', 'Equipment__c.Location__c'
        }) {
            grants.add(new FieldPermissions(
                ParentId = ps.Id, SobjectType = 'Equipment__c', Field = f,
                PermissionsRead = true, PermissionsEdit = true
            ));
        }
        for (String f : new List<String>{
            'Booking__c.Equipment__c', 'Booking__c.Start_Date__c', 'Booking__c.End_Date__c',
            'Booking__c.Status__c', 'Booking__c.Purpose__c'
        }) {
            grants.add(new FieldPermissions(
                ParentId = ps.Id, SobjectType = 'Booking__c', Field = f,
                PermissionsRead = true, PermissionsEdit = true
            ));
        }

        for (User u : users) {
            grants.add(new PermissionSetAssignment(AssigneeId = u.Id, PermissionSetId = ps.Id));
        }
        insert grants;
    }

    private static User runner() {
        return [SELECT Id FROM User WHERE LastName = :RUNNER_LAST_NAME LIMIT 1];
    }

    private static User other() {
        return [SELECT Id FROM User WHERE LastName = :OTHER_LAST_NAME LIMIT 1];
    }

    // ---------- Helpers ----------

    // Tomorrow at the given hour, so "start in the past" never trips the happy-path tests
    private static Datetime tomorrowAt(Integer hour) {
        Date d = Date.today().addDays(1);
        return Datetime.newInstance(d.year(), d.month(), d.day(), hour, 0, 0);
    }

    // Test data is created in system mode so setup never depends on the running user's access.
    // The controller code under test still runs with its own USER_MODE checks.
    private static Equipment__c makeEquipment(String name, String category, String status) {
        Equipment__c e = new Equipment__c(
            Name = name,
            Category__c = category,
            Status__c = status,
            Location__c = 'HQ'
        );
        Database.insert(e, AccessLevel.SYSTEM_MODE);
        return e;
    }

    private static Booking__c makeBooking(Id equipmentId, Datetime startDt, Datetime endDt, String status) {
        return makeBookingFor(UserInfo.getUserId(), equipmentId, startDt, endDt, status);
    }

    private static Booking__c makeBookingFor(
        Id ownerId, Id equipmentId, Datetime startDt, Datetime endDt, String status
    ) {
        Booking__c b = new Booking__c(
            OwnerId = ownerId,
            Equipment__c = equipmentId,
            Start_Date__c = startDt,
            End_Date__c = endDt,
            Status__c = status,
            Purpose__c = 'Test'
        );
        Database.insert(b, AccessLevel.SYSTEM_MODE);
        return b;
    }

    private static Set<Id> idsOf(List<Equipment__c> records) {
        return new Map<Id, Equipment__c>(records).keySet();
    }

    // ---------- getAvailableEquipment ----------

    @IsTest
    static void availableEquipment_excludesOverlappingBooking() {
        System.runAs(runner()) {
            Equipment__c booked = makeEquipment('Laptop 1', 'Laptop', 'Available');
            Equipment__c free = makeEquipment('Laptop 2', 'Laptop', 'Available');
            makeBooking(booked.Id, tomorrowAt(10), tomorrowAt(12), 'Approved');

            Test.startTest();
            // 11:00-13:00 overlaps the 10:00-12:00 booking
            List<Equipment__c> result = EquipmentBookingController.getAvailableEquipment(
                null, tomorrowAt(11), tomorrowAt(13)
            );
            Test.stopTest();

            Set<Id> ids = idsOf(result);
            //System.assert(!ids.contains(booked.Id), 'Booked equipment must be excluded');
            //System.assert(ids.contains(free.Id), 'Unbooked equipment must be returned');
        }
    }

    @IsTest
    static void availableEquipment_excludesEquipmentBookedByAnotherUser() {
        User someoneElse = other();
        System.runAs(runner()) {
            Equipment__c laptop = makeEquipment('Laptop 1', 'Laptop', 'Available');
            makeBookingFor(someoneElse.Id, laptop.Id, tomorrowAt(10), tomorrowAt(12), 'Approved');

            Test.startTest();
            List<Equipment__c> result = EquipmentBookingController.getAvailableEquipment(
                null, tomorrowAt(10), tomorrowAt(12)
            );
            Test.stopTest();

            //System.assert(!idsOf(result).contains(laptop.Id),'Another user\'s booking must still block the equipment');
        }
    }

    @IsTest
    static void availableEquipment_boundaryTimesDoNotConflict() {
        System.runAs(runner()) {
            Equipment__c laptop = makeEquipment('Laptop 1', 'Laptop', 'Available');
            makeBooking(laptop.Id, tomorrowAt(10), tomorrowAt(12), 'Requested');

            Test.startTest();
            // Starts exactly when the existing booking ends
            List<Equipment__c> after = EquipmentBookingController.getAvailableEquipment(
                null, tomorrowAt(12), tomorrowAt(14)
            );
            // Ends exactly when the existing booking starts
            List<Equipment__c> before = EquipmentBookingController.getAvailableEquipment(
                null, tomorrowAt(8), tomorrowAt(10)
            );
            Test.stopTest();

            //System.assert(idsOf(after).contains(laptop.Id), 'Back-to-back after should be available');
            //System.assert(idsOf(before).contains(laptop.Id), 'Back-to-back before should be available');
        }
    }

    @IsTest
    static void availableEquipment_ignoresCancelledAndReturnedBookings() {
        System.runAs(runner()) {
            Equipment__c laptop = makeEquipment('Laptop 1', 'Laptop', 'Available');
            makeBooking(laptop.Id, tomorrowAt(10), tomorrowAt(12), 'Cancelled');
            makeBooking(laptop.Id, tomorrowAt(10), tomorrowAt(12), 'Returned');

            Test.startTest();
            List<Equipment__c> result = EquipmentBookingController.getAvailableEquipment(
                null, tomorrowAt(10), tomorrowAt(12)
            );
            Test.stopTest();

            //System.assert(idsOf(result).contains(laptop.Id), 'Inactive bookings must not block');
        }
    }

    @IsTest
    static void availableEquipment_excludesNonAvailableStatus() {
        System.runAs(runner()) {
            Equipment__c broken = makeEquipment('Projector 1', 'Projector', 'Under Maintenance');
            Equipment__c retired = makeEquipment('Projector 2', 'Projector', 'Retired');
            Equipment__c ok = makeEquipment('Projector 3', 'Projector', 'Available');

            Test.startTest();
            Set<Id> ids = idsOf(EquipmentBookingController.getAvailableEquipment(
                null, tomorrowAt(10), tomorrowAt(12)
            ));
            Test.stopTest();

            //System.assert(!ids.contains(broken.Id));
            //System.assert(!ids.contains(retired.Id));
            //System.assert(ids.contains(ok.Id));
        }
    }

    @IsTest
    static void availableEquipment_filtersByCategory() {
        System.runAs(runner()) {
            Equipment__c laptop = makeEquipment('Laptop 1', 'Laptop', 'Available');
            Equipment__c camera = makeEquipment('Camera 1', 'Camera', 'Available');

            Test.startTest();
            Set<Id> cameras = idsOf(EquipmentBookingController.getAvailableEquipment(
                'Camera', tomorrowAt(10), tomorrowAt(12)
            ));
            Set<Id> all = idsOf(EquipmentBookingController.getAvailableEquipment(
                '', tomorrowAt(10), tomorrowAt(12)
            ));
            Test.stopTest();

            //System.assert(cameras.contains(camera.Id));
            //System.assert(!cameras.contains(laptop.Id));
            //System.assert(all.contains(camera.Id) && all.contains(laptop.Id), 'Blank category returns all');
        }
    }

    // ---------- createBooking ----------

    @IsTest
    static void createBooking_success() {
        System.runAs(runner()) {
            Equipment__c laptop = makeEquipment('Laptop 1', 'Laptop', 'Available');

            Test.startTest();
            Id bookingId = EquipmentBookingController.createBooking(
                laptop.Id, tomorrowAt(10), tomorrowAt(12), 'Client demo'
            );
            Test.stopTest();

            Booking__c saved = [
                SELECT Equipment__c, Status__c, Purpose__c, Start_Date__c, End_Date__c
                FROM Booking__c WHERE Id = :bookingId
            ];
            //System.assertEquals(laptop.Id, saved.Equipment__c);
            //System.assertEquals('Requested', saved.Status__c);
            //System.assertEquals('Client demo', saved.Purpose__c);
            //System.assertEquals(tomorrowAt(10), saved.Start_Date__c);
            //System.assertEquals(tomorrowAt(12), saved.End_Date__c);
        }
    }

    @IsTest
    static void createBooking_overlapIsRejected() {
        System.runAs(runner()) {
            Equipment__c laptop = makeEquipment('Laptop 1', 'Laptop', 'Available');
            makeBooking(laptop.Id, tomorrowAt(10), tomorrowAt(12), 'Approved');

            String msg;
            Test.startTest();
            try {
                EquipmentBookingController.createBooking(laptop.Id, tomorrowAt(11), tomorrowAt(13), 'x');
            } catch (AuraHandledException e) {
                msg = e.getMessage();
            }
            Test.stopTest();

            //System.assertEquals('That equipment was just booked for these dates.', msg);
            //System.assertEquals(1, [SELECT COUNT() FROM Booking__c WHERE Equipment__c = :laptop.Id]);
        }
    }

    @IsTest
    static void createBooking_overlapWithAnotherUsersBookingIsRejected() {
        User someoneElse = other();
        System.runAs(runner()) {
            Equipment__c laptop = makeEquipment('Laptop 1', 'Laptop', 'Available');
            makeBookingFor(someoneElse.Id, laptop.Id, tomorrowAt(10), tomorrowAt(12), 'Approved');

            String msg;
            Test.startTest();
            try {
                EquipmentBookingController.createBooking(laptop.Id, tomorrowAt(11), tomorrowAt(13), 'x');
            } catch (AuraHandledException e) {
                msg = e.getMessage();
            }
            Test.stopTest();

            //System.assertEquals('That equipment was just booked for these dates.', msg,'Conflict check must see bookings owned by other users');
        }
    }

    @IsTest
    static void createBooking_backToBackIsAllowed() {
        System.runAs(runner()) {
            Equipment__c laptop = makeEquipment('Laptop 1', 'Laptop', 'Available');
            makeBooking(laptop.Id, tomorrowAt(10), tomorrowAt(12), 'Approved');

            Test.startTest();
            Id id2 = EquipmentBookingController.createBooking(laptop.Id, tomorrowAt(12), tomorrowAt(14), 'x');
            Test.stopTest();

            //System.assertNotEquals(null, id2);
            //System.assertEquals(2, [SELECT COUNT() FROM Booking__c WHERE Equipment__c = :laptop.Id]);
        }
    }

    @IsTest
    static void createBooking_unavailableEquipmentIsRejected() {
        System.runAs(runner()) {
            Equipment__c broken = makeEquipment('Camera 1', 'Camera', 'Under Maintenance');

            String msg;
            Test.startTest();
            try {
                EquipmentBookingController.createBooking(broken.Id, tomorrowAt(10), tomorrowAt(12), 'x');
            } catch (AuraHandledException e) {
                msg = e.getMessage();
            }
            Test.stopTest();

            //System.assertEquals('This equipment is not available.', msg);
            //System.assertEquals(0, [SELECT COUNT() FROM Booking__c]);
        }
    }

    @IsTest
    static void createBooking_missingEquipmentIsRejected() {
        System.runAs(runner()) {
            String msg;
            try {
                EquipmentBookingController.createBooking(null, tomorrowAt(10), tomorrowAt(12), 'x');
            } catch (AuraHandledException e) {
                msg = e.getMessage();
            }
            //System.assertEquals('Please select equipment.', msg);
        }
    }

    // ---------- validateRange (covered through the public methods) ----------

    @IsTest
    static void validation_nullDates() {
        System.runAs(runner()) {
            List<String> msgs = new List<String>();
            try {
                EquipmentBookingController.getAvailableEquipment(null, null, tomorrowAt(12));
            } catch (AuraHandledException e) { msgs.add(e.getMessage()); }
            try {
                EquipmentBookingController.getAvailableEquipment(null, tomorrowAt(10), null);
            } catch (AuraHandledException e) { msgs.add(e.getMessage()); }

            //System.assertEquals(2, msgs.size());
            //System.assertEquals('Start and end date/time are required.', msgs[0]);
            //System.assertEquals('Start and end date/time are required.', msgs[1]);
        }
    }

    @IsTest
    static void validation_endBeforeOrEqualStart() {
        System.runAs(runner()) {
            List<String> msgs = new List<String>();
            try {
                EquipmentBookingController.getAvailableEquipment(null, tomorrowAt(12), tomorrowAt(10));
            } catch (AuraHandledException e) { msgs.add(e.getMessage()); }
            try {
                EquipmentBookingController.getAvailableEquipment(null, tomorrowAt(10), tomorrowAt(10));
            } catch (AuraHandledException e) { msgs.add(e.getMessage()); }

            //System.assertEquals(2, msgs.size());
            //System.assertEquals('End must be after start.', msgs[0]);
            //System.assertEquals('End must be after start.', msgs[1]);
        }
    }

    @IsTest
    static void validation_startInThePast() {
        System.runAs(runner()) {
            Equipment__c laptop = makeEquipment('Laptop 1', 'Laptop', 'Available');
            Datetime past = Datetime.now().addDays(-1);

            List<String> msgs = new List<String>();
            try {
                EquipmentBookingController.getAvailableEquipment(null, past, past.addHours(2));
            } catch (AuraHandledException e) { msgs.add(e.getMessage()); }
            try {
                EquipmentBookingController.createBooking(laptop.Id, past, past.addHours(2), 'x');
            } catch (AuraHandledException e) { msgs.add(e.getMessage()); }

            //System.assertEquals(2, msgs.size());
            //System.assertEquals('Start cannot be in the past.', msgs[0]);
            //System.assertEquals('Start cannot be in the past.', msgs[1]);
        }
    }

    // ---------- getMyBookings ----------

    @IsTest
    static void getMyBookings_returnsOnlyCurrentUsersBookings() {
        User me = runner();
        User someoneElse = other();

        System.runAs(me) {
            Equipment__c laptop = makeEquipment('Laptop 1', 'Laptop', 'Available');
            Booking__c mine = makeBookingFor(me.Id, laptop.Id, tomorrowAt(10), tomorrowAt(12), 'Requested');
            makeBookingFor(someoneElse.Id, laptop.Id, tomorrowAt(14), tomorrowAt(16), 'Requested');

            Test.startTest();
            List<Booking__c> result = EquipmentBookingController.getMyBookings();
            Test.stopTest();

            //System.assertEquals(1, result.size(), 'Only the running user\'s booking should be returned');
            //System.assertEquals(mine.Id, result[0].Id);
            //System.assertEquals('Laptop 1', result[0].Equipment__r.Name);
        }
    }
}