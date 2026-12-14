
trigger OpportunityTrigger on Opportunity (after update) {

    if (Trigger.isAfter && Trigger.isUpdate) {

        List<Opportunity> closedWonOpportunities =
            new List<Opportunity>();

        for (Opportunity newOpp : Trigger.new) {

            Opportunity oldOpp =
                Trigger.oldMap.get(newOpp.Id);

            // Detect the transition to Closed Won
            if (
                oldOpp.StageName != 'Closed Won' &&
                newOpp.StageName == 'Closed Won'
            ) {
                closedWonOpportunities.add(newOpp);
            }
        }

        if (!closedWonOpportunities.isEmpty()) {
            OpportunityClosedWonHandler.handleClosedWon(
                closedWonOpportunities
            );
        }
    }
}
