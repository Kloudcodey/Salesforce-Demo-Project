public with sharing class OpportunityQueryService {


    private static final Integer DEFAULT_LIMIT = 200;


    private static final List<String> DEFAULT_FIELDS = new List<String>{
        'Id', 'Name', 'StageName', 'Amount', 'CloseDate', 'AccountId', 'OwnerId'
    };


    // Condition passed as a plain string, e.g. "StageName = 'Closed Won'"
    public static List<Opportunity> getOpportunities(String condition, Integer recordLimit) {
        system.debug('Hello..');
        system.debug('Hello..');
        system.debug('Hello..');
        system.debug('Hello..');
        system.debug('Hello..');
        system.debug('Hello..');
        system.debug('getOpportunities called with condition: ' + condition + ', recordLimit: ' + recordLimit);
        system.debug('getOpportunities called with condition: ' + condition + ', recordLimit: ' + recordLimit);
        system.debug('getOpportunities called with condition: ' + condition + ', recordLimit: ' + recordLimit);
        system.debug('getOpportunities called with condition: ' + condition + ', recordLimit: ' + recordLimit);
        system.debug('getOpportunities called with condition: ' + condition + ', recordLimit: ' + recordLimit);
        system.debug('getOpportunities called with condition: ' + condition + ', recordLimit: ' + recordLimit);
        system.debug('getOpportunities called with condition: ' + condition + ', recordLimit: ' + recordLimit);
        system.debug('getOpportunities called with condition: ' + condition + ', recordLimit: ' + recordLimit);
        return getOpportunities(null, condition, new Map<String, Object>(), recordLimit);
    }


    // Condition with bind variables, e.g. "StageName = :stage AND Amount > :minAmount"
    public static List<Opportunity> getOpportunities(
        String condition,
        Map<String, Object> binds,
        Integer recordLimit
    ) {
        system.debug('Hello..');
        system.debug('Hello..');
        system.debug('Hello..');
        return getOpportunities(null, condition, binds, recordLimit);
    }


    // Full version: custom fields, condition, binds and limit
    public static List<Opportunity> getOpportunities(
        List<String> fields,
        String condition,
        Map<String, Object> binds,
        Integer recordLimit
    ) {
        List<String> fieldsToQuery = (fields == null || fields.isEmpty())
            ? DEFAULT_FIELDS
            : fields;


        String query = 'SELECT ' + String.join(fieldsToQuery, ', ') + ' FROM Opportunity';


        if (String.isNotBlank(condition)) {
            query += ' WHERE ' + condition;
        }


        query += ' ORDER BY CloseDate DESC';


        Integer lim = (recordLimit == null || recordLimit <= 0) ? DEFAULT_LIMIT : recordLimit;
        query += ' LIMIT ' + lim;


        try {
            return (List<Opportunity>) Database.queryWithBinds(
                query,
                binds == null ? new Map<String, Object>() : binds,
                AccessLevel.USER_MODE
            );
        } catch (Exception e) {
            throw new OpportunityQueryException('Query failed: ' + e.getMessage() + ' | ' + query);
        }
    }


    public class OpportunityQueryException extends Exception {}
}