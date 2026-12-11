
trigger LeadTrigger on Lead (after update) {

    if (Trigger.isAfter && Trigger.isUpdate) {

        List<Lead> convertedLeads = new List<Lead>();

        for (Lead newLead : Trigger.new) {

            Lead oldLead = Trigger.oldMap.get(newLead.Id);

            if (
                oldLead.IsConverted == false &&
                newLead.IsConverted == true
            ) {
                convertedLeads.add(newLead);
            }
        }

        if (!convertedLeads.isEmpty()) {
            LeadConversionHandler.handleConvertedLeads(convertedLeads);
        }
    }
}
