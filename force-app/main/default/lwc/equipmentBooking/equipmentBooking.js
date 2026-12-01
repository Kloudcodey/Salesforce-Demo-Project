import { LightningElement, wire } from 'lwc';
import { ShowToastEvent } from 'lightning/platformShowToastEvent';
import { refreshApex } from '@salesforce/apex';
import getAvailableEquipment from '@salesforce/apex/EquipmentBookingController.getAvailableEquipment';
import createBooking from '@salesforce/apex/EquipmentBookingController.createBooking';
import getMyBookings from '@salesforce/apex/EquipmentBookingController.getMyBookings';

const COLUMNS = [
    { label: 'Booking', fieldName: 'Name' },
    { label: 'Equipment', fieldName: 'equipmentName' },
    { label: 'Start', fieldName: 'Start_Date__c', type: 'date',
      typeAttributes: { year: 'numeric', month: 'short', day: '2-digit', hour: '2-digit', minute: '2-digit' } },
    { label: 'End', fieldName: 'End_Date__c', type: 'date',
      typeAttributes: { year: 'numeric', month: 'short', day: '2-digit', hour: '2-digit', minute: '2-digit' } },
    { label: 'Status', fieldName: 'Status__c' }
];

export default class EquipmentBooking extends LightningElement {
    columns = COLUMNS;
    category = '';
    startDt;
    endDt;
    purpose = '';
    equipment = [];
    searched = false;
    bookings = [];
    wiredBookings;

    categoryOptions = [
        { label: 'All', value: '' },
        { label: 'Laptop', value: 'Laptop' },
        { label: 'Projector', value: 'Projector' },
        { label: 'Camera', value: 'Camera' },
        { label: 'Vehicle', value: 'Vehicle' }
    ];

    @wire(getMyBookings)
    wiredMyBookings(result) {
        this.wiredBookings = result;
        if (result.data) {
            this.bookings = result.data.map((b) => ({
                ...b,
                equipmentName: b.Equipment__r?.Name
            }));
        }
    }

    get hasEquipment() {
        return this.equipment.length > 0;
    }
    get noResults() {
        return this.searched && this.equipment.length === 0;
    }

    handleCategory(e) { this.category = e.detail.value; }
    handlePurpose(e) { this.purpose = e.detail.value; }
    handleInput(e) {
        if (e.target.name === 'start') this.startDt = e.detail.value;
        else this.endDt = e.detail.value;
    }

    async handleSearch() {
        try {
            this.equipment = await getAvailableEquipment({
                category: this.category,
                startDt: this.startDt,
                endDt: this.endDt
            });
            this.searched = true;
        } catch (e) {
            this.toast('Error', this.message(e), 'error');
        }
    }

    async handleBook(event) {
        try {
            await createBooking({
                equipmentId: event.target.dataset.id,
                startDt: this.startDt,
                endDt: this.endDt,
                purpose: this.purpose
            });
            this.toast('Success', 'Booking requested.', 'success');
            await Promise.all([refreshApex(this.wiredBookings), this.handleSearch()]);
        } catch (e) {
            this.toast('Error', this.message(e), 'error');
        }
    }

    message(e) {
        return e?.body?.message || 'Something went wrong.';
    }

    toast(title, message, variant) {
        this.dispatchEvent(new ShowToastEvent({ title, message, variant }));
    }
}